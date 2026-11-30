import './test-profile.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import * as entry from '../lib/index.js'
import {
  POLICY_DEFAULTS,
  decideEffort,
  evidenceBumps,
  normalizePolicyConfig,
  rampBumps,
} from '../lib/policy.js'
import { effortForRank, normalizeEfforts, rankOf } from '../lib/routing.js'
import * as pollGuard from '../src/client/poll-guard.js'
import * as ids from '../src/client/ids.js'

test('NEXT calibration: production ramps stay unchanged during the evidence-gathering cycle', () => {
  assert.deepEqual(POLICY_DEFAULTS.toolRamp, [48000, 128000])
  assert.deepEqual(POLICY_DEFAULTS.briefRamp, [400, 1600])
  assert.equal(entry.DEFAULT_CONFIG.toolRamp, '48000,128000')
  assert.equal(entry.DEFAULT_CONFIG.briefRamp, '400,1600')
  assert.equal(entry.Config({}).toolRamp, '48000,128000')
  assert.equal(entry.Config({ toolRamp: '9000,18000,36000' }).toolRamp, '9000,18000,36000',
    'an explicit user ramp is never overwritten')
  assert.deepEqual(normalizePolicyConfig({}).toolRamp, [48000, 128000])
})

test('NEXT multi-rung control: any number of rungs works, with strict greater-than boundaries', () => {
  const ramp = [8000, 16000, 32000, 64000]
  assert.deepEqual(normalizePolicyConfig({ toolRamp: ramp }).toolRamp, ramp)
  assert.equal(rampBumps(64000, ramp), 3, 'equality does not cross the fourth rung')
  assert.equal(rampBumps(64001, ramp), 4)
  assert.equal(rampBumps(128000, [...ramp, 96000, 128000]), 5)
})

test('NEXT multi-level: maxEscalations permits an explicit 1..6 cap without changing the default', () => {
  assert.equal(entry.Config({}).maxEscalations, 2)
  assert.equal(entry.Config({ maxEscalations: 4 }).maxEscalations, 4)
  assert.equal(normalizePolicyConfig({ maxEscalations: 6 }).maxEscalations, 6)
  assert.throws(() => entry.Config({ maxEscalations: 0 }))
  assert.throws(() => entry.Config({ maxEscalations: 7 }))
  assert.equal(normalizePolicyConfig({ maxEscalations: 99 }).maxEscalations, 6)

  const signals = {
    taskOpen: true,
    originClass: 'standard',
    stepClass: null,
    weightedErrors: 2,
    weightedRepeats: 0,
    briefVolume: 0,
    toolVolume: 0,
    todoBump: 1,
    subagentReturn: 1,
    compaction: 1,
    carry: 1,
  }
  const raised = decideEffort(normalizePolicyConfig({ maxEscalations: 4 }), signals)
  const defaultCapped = decideEffort(normalizePolicyConfig({ maxEscalations: 2 }), signals)
  assert.equal(raised.targetRank - defaultCapped.targetRank, 2,
    'the configured cap limits the combined error channel, not merely evidenceBumps')
  assert.equal(evidenceBumps(99, 0, normalizePolicyConfig({ maxEscalations: 6 })), 2,
    'pure error/repeat evidence itself still has only two rungs')
})

test('NEXT multi-level: ultra is accepted by the shared default/subagent effort contract', () => {
  const defaults = entry.Config({ defaultLevel: 'ultra', subagentEffort: 'ultra' })
  assert.equal(entry.readVolatile(defaults.defaultLevel, 'auto'), 'ultra')
  assert.equal(entry.readVolatile(defaults.subagentEffort, 'inherit'), 'ultra')
})

test('NEXT allow-list: advertised vendor ids survive normalization while reserved ids stay excluded', () => {
  const cfg = normalizePolicyConfig({ allowedEfforts: ['low', 'vendor-3', 'vendor-3'] })
  assert.deepEqual(cfg.allowedEfforts, ['low', 'vendor-3'])
  assert.equal(cfg.allowedError, null)

  const reserved = normalizePolicyConfig({ allowedEfforts: ['auto', 'off', 'none', 'vendor-3', ''] })
  assert.deepEqual(reserved.allowedEfforts, ['vendor-3'])
  assert.match(reserved.allowedError, /reserved selector/)
  assert.match(reserved.allowedError, /empty selector id/)
})

test('NEXT telemetry: decisionObservation preserves raw weighted values alongside display rounding', async () => {
  const { decisionObservation } = await import('../lib/observation.js')
  const raw = 0.3 * 6
  const sig = {
    warmup: false,
    briefTokens: 10,
    briefEffective: 8,
    briefVolume: 7,
    briefVolumeRaw: 70,
    toolVolume: 20,
    toolVolumeRaw: 200,
    taskErrors: 6,
    taskRepeats: 0,
    weightedErrors: raw,
    weightedRepeats: raw,
    errorSources: { tool: 6 },
    pressure: 0.5,
    sessionTokens: 1000,
    projectionsAvailable: true,
    contextPressureAvailable: true,
    tokenUsageAvailable: true,
    todosAvailable: true,
    todosCount: 2,
    todoTransitions: 1,
    todoBump: 1,
    subagentReturn: 0,
    compaction: 1,
    carry: 0,
    consecSameTool: 0,
    frugal: false,
    frugalWhy: 'not-used',
  }
  const row = decisionObservation({ baseClass: 'standard', stepClass: null }, sig)
  assert.equal(row.originClass, 'standard')
  assert.equal(row.stepClass, null)
  assert.equal(row.weightedErrors, 1.8)
  assert.equal(row.weightedRepeats, 1.8)
  assert.equal(row.weightedErrorsRaw, raw)
  assert.equal(row.weightedRepeatsRaw, raw)
  assert.equal(row.briefVolumeRaw, 70)
  assert.equal(row.contextPressure, 0.5)
  assert.equal(row.todoBump, true)
  assert.equal(row.compaction, true)
  assert.equal(row.frugalWhy, null, 'a non-frugal row never leaks a stale reason')
  assert.equal(JSON.parse(JSON.stringify(row)).weightedErrorsRaw, raw)

  const replayCfg = normalizePolicyConfig({ escalateOnErrors: 1, errorDecay: [1, 0.8] })
  const live = evidenceBumps(raw, 0, replayCfg)
  const replayed = evidenceBumps(row.weightedErrorsRaw ?? row.weightedErrors, 0, replayCfg)
  assert.equal(replayed, live)
  assert.notEqual(evidenceBumps(row.weightedErrors, 0, replayCfg), live,
    'this fixture proves why replay must prefer the raw field')
})

test('NEXT routing control: a fractional advertised rank is exactly selectable at its own strength', () => {
  const supported = ['low', 'vendor-a', 'vendor-b', 'high']
  assert.equal(effortForRank(3, supported).effort, 'vendor-a')
  assert.equal(effortForRank(4.5, supported).effort, 'vendor-b')
})

test('NEXT normalized routing: every advertised top is six, regardless of its name', () => {
  assert.equal(rankOf('max'), 6)
  assert.equal(rankOf('ultra'), 6)
  assert.deepEqual(normalizeEfforts(['low', 'high', 'max']).items.map((item) => item.rank), [2, 4, 6])
  assert.deepEqual(normalizeEfforts(['low', 'high', 'max', 'ultra']).items.map((item) => item.rank), [1.5, 3, 4.5, 6])
  assert.equal(effortForRank(6, ['low', 'high', 'max']).effort, 'max')
  assert.equal(effortForRank(6, ['low', 'high', 'max', 'ultra']).effort, 'ultra')
  assert.equal(effortForRank(6, ['only']).effort, 'only')
})

test('NEXT normalized routing: positive Auto targets never select off, even at high resolution', () => {
  for (const count of [1, 3, 6, 12, 20]) {
    const levels = ['off', ...Array.from({ length: count }, (_, index) => 'level-' + index)]
    const items = normalizeEfforts(levels).items
    assert.equal(items[0].rank, 0)
    for (let index = 1; index < items.length; index += 1) {
      assert.ok(Math.abs(items[index].rank - 6 * index / count) < 1e-12)
    }
    // A positive target always stays on the thinking side of the ladder. Which
    // positive level it lands on follows exact/nearest resolution — with 12+
    // levels rank 1 has an exact owner, so asserting 'level-0' here would
    // contradict the exact-addressability this same normalization provides.
    const selected = effortForRank(1, levels)
    assert.notEqual(selected.effort, 'off')
    assert.ok(selected.rank > 0)
    // A target below the model's weakest positive level still clamps INTO the
    // model instead of switching thinking off.
    const tiny = effortForRank(0.1, levels)
    assert.equal(tiny.effort, 'level-0')
    assert.equal(tiny.rank, 6 / count)
  }
  assert.equal(effortForRank(0, ['off', 'low']).effort, 'off', 'explicit rank zero remains available to manual mapping')
})

test('NEXT net strength: frugal is composed before the hard ceiling, not applied after it', () => {
  const cfg = normalizePolicyConfig({})
  const decisive = decideEffort(cfg, {
    originClass: 'engineering',
    weightedErrors: 2,
    toolVolume: 128001,
    frugal: true,
    frugalWhy: 'subagent',
  })
  assert.equal(decisive.targetRank, 6, '4 + 2 error + 2 volume - 1 frugal = 7, then ceiling 6')
  const cheap = decideEffort(cfg, {
    originClass: 'engineering', frugal: true, frugalWhy: 'subagent',
  })
  assert.equal(cheap.targetRank, 3, 'with no positive evidence the same frugal signal still saves one rank')
})

test('NEXT net strength: frugal is also composed before the trivial lift cap', () => {
  const decision = decideEffort(normalizePolicyConfig({}), {
    originClass: 'trivial',
    briefVolume: 5000,
    toolVolume: 200000,
    frugal: true,
    frugalWhy: 'subagent',
  })
  assert.equal(decision.targetRank, 3,
    'trivial origin 2 + positive lift 2 - frugal 1 = 3; capping the positive lift first would incorrectly produce 2')
})

test('NEXT cleanup: test-only client helpers are no longer public production exports', () => {
  assert.equal(Object.hasOwn(pollGuard, 'updateHint'), false)
  assert.equal(Object.hasOwn(ids, 'sessionIdFromUrl'), false)
  assert.equal(Object.hasOwn(ids, 'SESSION_ID_IN_URL_RE'), false)
})
