import './test-profile.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as entry from '../lib/index.js'
import {
  QUALITY_CONTRACT,
  assignQualityArm,
  classifyQualityOutcome,
  hashQualityKey,
  parseQualityArms,
  qualityConfigForDecision,
  sanitizeQualityRecord,
} from '../lib/quality.js'
import { createQualityStore } from '../lib/quality-store.js'

const ARMS = [
  { id: 'baseline', weight: 1 },
  { id: 'tool16k', weight: 1, toolRamp: [16000] },
]

function recordFixture(overrides = {}) {
  return {
    contract: QUALITY_CONTRACT,
    id: '1'.repeat(64),
    at: 1000,
    experimentId: 'quality-v1',
    parentHash: 'a'.repeat(64),
    sessionHash: 'b'.repeat(64),
    modelHash: 'c'.repeat(64),
    arm: 'baseline',
    origin: 'engineering',
    subagent: false,
    budgetBand: 'below',
    decisionStep: 3,
    decisionEventSeq: 40,
    horizonSteps: 1,
    targetRank: 4,
    actualEffort: 'high',
    actualRank: 4,
    status: 'clean',
    toolCalls: 1,
    toolErrors: 0,
    severeFailures: 0,
    hardViolations: 0,
    ...overrides,
  }
}

test('QualityContract-v1 config is opt-in and arms accept only scheduling overrides', () => {
  const off = entry.Config({})
  assert.equal(entry.readVolatile(off.qualityMode, 'off'), 'off')
  assert.equal(entry.readVolatile(off.qualityHorizonSteps, 1), 1)
  assert.equal(entry.readVolatile(off.qualityRecordLimit, 2000), 2000)
  const configured = entry.Config({
    qualityMode: 'ab',
    qualityExperimentId: 'quality-v1',
    qualityArms: JSON.stringify(ARMS),
  })
  assert.equal(entry.readVolatile(configured.qualityMode, 'off'), 'ab')
  assert.equal(entry.readVolatile(configured.qualityExperimentId, ''), 'quality-v1')

  assert.deepEqual(parseQualityArms(JSON.stringify(ARMS)), ARMS)
  for (const unsafe of [{ routes: { hard: 'max' } }, { allowedEfforts: ['max'] }, { prompt: 'secret' }]) {
    assert.throws(() => parseQualityArms(JSON.stringify([
      { id: 'baseline', weight: 1 },
      { id: 'unsafe', weight: 1, ...unsafe },
    ])), /unsupported|override|field/i)
  }
  assert.throws(() => parseQualityArms('[{"id":"candidate","weight":1}]'), /baseline/)
  for (const override of [{ briefRamp: [1] }, { toolRamp: [1] }, { maxEscalations: 1 }]) {
    assert.throws(() => parseQualityArms(JSON.stringify([
      { id: 'baseline', weight: 1, ...override },
      { id: 'candidate', weight: 1 },
    ])), /baseline|override/i, 'the baseline must remain the unmodified production policy')
  }
})

test('QualityContract-v1 assignment is stable before outcomes and inherited by children', () => {
  const first = assignQualityArm({ experimentId: 'quality-v1', parentKey: 'raw-parent', arms: ARMS })
  const repeated = assignQualityArm({ experimentId: 'quality-v1', parentKey: 'raw-parent', arms: ARMS })
  const child = assignQualityArm({ experimentId: 'quality-v1', parentKey: 'raw-parent', arms: ARMS })
  assert.equal(first.id, repeated.id)
  assert.equal(child.id, first.id, 'a child uses the parent assignment, not a fresh per-step draw')
  assert.ok(ARMS.some((arm) => arm.id === first.id))
  assert.notEqual(hashQualityKey('raw-parent'), 'raw-parent')
  assert.match(hashQualityKey('raw-parent'), /^[a-f0-9]{64}$/)

  const deterministic = assignQualityArm({
    experimentId: 'quality-v1', parentKey: 'any-parent',
    arms: [{ id: 'baseline', weight: 1 }, { id: 'disabled', weight: 0, toolRamp: [1] }],
  })
  assert.equal(deterministic.id, 'baseline', 'zero-weight arms are never selected')
  assert.throws(() => assignQualityArm({ experimentId: 'quality-v1', parentKey: 'p', arms: [] }))
})

test('QualityContract-v1 candidate derivation cannot mutate safety settings or the base config', () => {
  const base = Object.freeze({
    briefRamp: [400, 1600], toolRamp: [48000, 128000], maxEscalations: 2,
    routes: Object.freeze({ hard: 'max' }), allowedEfforts: Object.freeze(['low', 'max']),
  })
  const candidate = qualityConfigForDecision(base, ARMS[1])
  assert.deepEqual(candidate.toolRamp, [16000])
  assert.deepEqual(candidate.briefRamp, base.briefRamp)
  assert.equal(candidate.routes, base.routes)
  assert.equal(candidate.allowedEfforts, base.allowedEfforts)
  assert.deepEqual(base.toolRamp, [48000, 128000])
})

test('QualityContract-v1 outcome includes same-step post-decision errors without extending H', () => {
  const outcome = classifyQualityOutcome({
    decisionStep: 3,
    decisionEventSeq: 40,
    horizonSteps: 1,
    batches: [
      { step: 3, results: [
        { eventSeq: 39, error: true },
        { eventSeq: 40, error: true },
        { eventSeq: 41, error: true },
      ] },
      { step: 4, results: [
        { eventSeq: 42, error: false },
        { eventSeq: 43, error: true },
        { eventSeq: 43, error: true },
      ] },
      { step: 5, results: [{ eventSeq: 44, error: true }] },
    ],
  })
  assert.deepEqual(outcome, {
    status: 'error', toolCalls: 3, toolErrors: 2, severeFailures: 0, hardViolations: 0,
  }, 'same-step pre-decision, old, duplicate and H+1 errors are excluded; post-decision errors count')

  assert.equal(classifyQualityOutcome({
    decisionStep: 3, decisionEventSeq: 40, horizonSteps: 1,
    batches: [{ step: 4, results: [] }],
  }).status, 'censored', 'no tool call is missing evidence, never a success')

  assert.equal(classifyQualityOutcome({
    decisionStep: 3, decisionEventSeq: 40, horizonSteps: 1,
    batches: [{ step: 4, results: [{ eventSeq: 42, error: true, severe: true }] }],
  }).status, 'severe')
  assert.equal(classifyQualityOutcome({
    decisionStep: 3, decisionEventSeq: 40, horizonSteps: 1,
    batches: [{ step: 4, hardViolation: true, results: [{ eventSeq: 42, error: false }] }],
  }).status, 'hard-violation')

  assert.equal(classifyQualityOutcome({
    decisionStep: 3, decisionEventSeq: 40, decisionGeneration: 'replacement', horizonSteps: 1,
    batches: [
      { step: 4, generation: 'replaced', results: [{ eventSeq: 41, error: true }] },
      { step: 4, generation: 'replacement', results: [{ eventSeq: 42, error: false }] },
    ],
  }).status, 'clean', 'an old branch generation cannot contaminate the replacement outcome')
})

test('QualityContract-v1 record whitelist rejects text, secrets and invalid numeric values', () => {
  const clean = sanitizeQualityRecord(recordFixture())
  assert.equal(clean.contract, 'QualityContract-v1')
  assert.equal(Object.hasOwn(clean, 'brief'), false)
  for (const field of ['brief', 'toolArguments', 'output', 'token', 'apiKey']) {
    assert.throws(() => sanitizeQualityRecord(recordFixture({ [field]: 'do-not-persist' })), /field|whitelist/i)
  }
  for (const value of [NaN, Infinity, -1, 7]) {
    assert.throws(() => sanitizeQualityRecord(recordFixture({ targetRank: value })))
  }
  assert.throws(() => sanitizeQualityRecord(recordFixture({ decisionEventSeq: 1.5 })))
})

test('QualityContract-v1 store is local, bounded, durable and TTL-evicting', () => {
  const dir = mkdtempSync(join(tmpdir(), 'er-quality-store-'))
  const file = join(dir, 'quality.json')
  let now = 1000
  const options = () => ({
    limit: 2, retentionDays: 14, now: () => now, info() {}, warn() {},
  })
  const store = createQualityStore(file, options())
  store.record(recordFixture({ at: now }))
  now += 1
  store.record(recordFixture({ id: '2'.repeat(64), at: now, status: 'censored', toolCalls: 0 }))
  now += 1
  store.record(recordFixture({ id: '3'.repeat(64), at: now, status: 'error', toolErrors: 1 }))
  assert.deepEqual(store.list().map((row) => row.id), ['2'.repeat(64), '3'.repeat(64)])
  store.flush()
  assert.ok(existsSync(file))
  assert.equal(readFileSync(file, 'utf8').includes('raw-parent'), false)

  const reopened = createQualityStore(file, options())
  assert.equal(reopened.list().length, 2)
  now += 15 * 24 * 60 * 60 * 1000
  assert.deepEqual(reopened.list(), [], 'records beyond the retention period disappear')
  reopened.dispose()
  reopened.dispose()
})

test('QualityContract-v1 off mode creates no quality store side effect', () => {
  const dir = mkdtempSync(join(tmpdir(), 'er-quality-off-'))
  const file = join(dir, 'quality.json')
  const store = createQualityStore(file, { enabled: false, info() {}, warn() {} })
  store.record(recordFixture())
  store.flush()
  assert.deepEqual(store.list(), [])
  assert.equal(existsSync(file), false)
})
