import './test-profile.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import {
  ENGINEERING,
  TRIVIAL,
  createModernHost,
  loadApplyForRuntime,
  setTestRuntimeVersion,
  toolResult,
  userMessage,
} from './helpers/host-0.2.2-harness.mjs'

const entry = await loadApplyForRuntime('0.2.2-rc.3')
const settle = () => new Promise((resolve) => setImmediate(resolve))
const nativeAuto = () => ({ provider: 'gw', model: 'thinker', reasoningEffort: 'auto' })
const nativeEffort = (reasoningEffort) => ({ provider: 'gw', model: 'thinker', reasoningEffort })

function modern(t, config = {}, hostOptions = {}) {
  setTestRuntimeVersion('0.2.2-rc.3')
  const host = createModernHost({
    apply: entry.apply,
    config: entry.Config(config),
    ...hostOptions,
  })
  t.after(() => host.dispose())
  return host
}

async function autoModern(t, config = {}, hostOptions = {}) {
  const host = modern(t, config, hostOptions)
  await host.primeCapability()
  return host
}

async function announced(host, ...args) {
  const created = host.createAgent(...args)
  await host.announceAgent(created.agent)
  return created
}

function countSelects(agent) {
  const select = agent.model.select
  const calls = []
  agent.model.select = function countedSelect(next) {
    calls.push(next)
    return select.call(this, next)
  }
  return calls
}

test('NEXT FR-040: a cold Auto capture omits an unavailable effort instead of serializing undefined', async (t) => {
  const host = modern(t, {}, { resolvePending: new Promise(() => {}) })
  const { agent } = await announced(host, 'next-cold-auto-capture', {
    effort: 'auto', pending: nativeAuto(),
  })
  agent.session.append('turn/start', { turn: 1 })
  await host.emit('agent/inbox/claimed', { agent, message: userMessage(ENGINEERING), turn: 1 })

  const capture = agent.model.current()
  assert.equal(capture.reasoningEffort, undefined,
    'an unresolved model cannot schedule a concrete level')
  assert.equal(Object.hasOwn(capture, 'reasoningEffort'), false,
    'the request header snapshot rejects an own undefined property')
  assert.deepEqual(JSON.parse(JSON.stringify(capture)), { provider: 'gw', model: 'thinker' })
})

test('NEXT FR-041: a same-step native Auto to manual change invalidates only the stale capture', async (t) => {
  const host = await autoModern(t)
  const { agent } = host.createAgent('next-current-manual-takeover', {
    effort: 'auto', pending: nativeAuto(),
  })
  await host.announceAgent(agent)
  agent.session.append('turn/start', { turn: 1 })
  await host.emit('agent/inbox/claimed', { agent, message: userMessage(ENGINEERING), turn: 1 })

  const first = agent.model.current()
  assert.equal(first.reasoningEffort, 'high')
  assert.deepEqual(agent.model.current(), first, 'an unchanged raw selection reuses the capture')

  agent.model.select(nativeEffort('max'))
  assert.equal(host.rawCurrent(agent).reasoningEffort, 'max')
  assert.equal(agent.model.current().reasoningEffort, 'max',
    'the cached Auto capture must not hide a newer explicit native selection')
  assert.equal(host.logs.filter((line) => line.includes(agent.id) && line.includes('rank ')).length, 1,
    'manual takeover must not schedule a second time in the same step')
})

test('NEXT FR-040/041: a same-step Auto model change is replanned instead of leaking the sentinel', async (t) => {
  const host = await autoModern(t)
  await host.primeCapability({ model: 'thinker-2' })
  const { agent } = await announced(host, 'next-current-auto-model-change', {
    effort: 'auto', pending: nativeAuto(),
  })
  const result = await host.runStep(agent, {
    claimed: [userMessage(ENGINEERING)],
    afterFirstCapture({ selection }) {
      assert.equal(selection.reasoningEffort, 'high')
      agent.model.select({ provider: 'gw', model: 'thinker-2', reasoningEffort: 'auto' })
    },
  })
  assert.equal(result.kind, undefined, 'pre-step must enter rather than reject unresolved Auto')
  assert.equal(result.config.model, 'thinker-2')
  assert.equal(result.config.reasoningEffort, 'high', 'the new raw Auto selection needs its own current-step plan')
  assert.equal(result.attempts, 1)
  assert.deepEqual(host.requests.map((item) => [item.model, item.reasoningEffort]), [
    ['thinker-2', 'high'],
  ], 'the replacement capture is what the request actually sends')
  assert.equal(host.rawCurrent(agent).reasoningEffort, 'auto',
    'the native Auto selection is never rewritten by the capture')
})

test('NEXT FR-073: a consumed manual selection is not mistaken for an Auto echo on later turns', async (t) => {
  const host = await autoModern(t)
  const { agent } = await announced(host, 'next-manual-after-auto-echo', {
    effort: 'auto', pending: nativeAuto(),
  })
  const manual = await host.runStep(agent, {
    claimed: [userMessage(TRIVIAL)],
    afterFirstCapture({ selection }) {
      assert.equal(selection.reasoningEffort, 'low')
      agent.model.select(nativeEffort('low'))
    },
  })
  assert.equal(manual.config.reasoningEffort, 'low')
  assert.equal(agent.session.projection('modelSelection').pending, null, 'the request consumed the explicit pending pick')

  const next = await host.runStep(agent, { turn: 2, claimed: [userMessage(ENGINEERING)] })
  assert.equal(next.config.reasoningEffort, 'low',
    'an old plugin decision is not ownership evidence for a concrete native selection')
  const later = await host.runStep(agent, { turn: 3, claimed: [userMessage(ENGINEERING)] })
  assert.equal(later.config.reasoningEffort, 'low', 'manual ownership remains stable across later turns')
})

test('NEXT FR-044/073: replacement concrete state cannot borrow the old generation Auto witness', async (t) => {
  const host = await autoModern(t)
  const id = 'next-replacement-manual'
  const original = await announced(host, id)
  const automatic = await host.runStep(original.agent, { claimed: [userMessage(TRIVIAL)] })
  assert.equal(automatic.config.reasoningEffort, 'low')

  const replacement = await announced(host, id, {
    effort: 'low',
    pending: null,
    lastUsed: nativeEffort('low'),
  })
  const manual = await host.runStep(replacement.agent, {
    turn: 2, step: 1, claimed: [userMessage(ENGINEERING)],
  })
  assert.equal(manual.config.reasoningEffort, 'low',
    'the old Auto decision belongs to the replaced generation, not this concrete native selection')
  assert.equal(replacement.agent.model.current().reasoningEffort, 'low')
  assert.equal(replacement.selectionEvents.length, 0)
})

test('NEXT FR-073/074: a fixed default stays fixed across consecutive turns', async (t) => {
  const host = await autoModern(t, { defaultLevel: 'high' })
  const { agent } = await announced(host, 'next-fixed-default-two-turns', { effort: undefined })
  const first = await host.runStep(agent, { claimed: [userMessage(TRIVIAL)] })
  const second = await host.runStep(agent, { turn: 2, claimed: [userMessage(TRIVIAL)] })
  assert.equal(first.config.reasoningEffort, 'high')
  assert.equal(second.config.reasoningEffort, 'high',
    'the previous fixed capture is not proof that the new turn is logical Auto')
  assert.equal(host.logs.filter((line) => line.includes(agent.id) && line.includes('rank ')).length, 0)
})

test('NEXT FR-076: a fixed default never writes native model/selection state', async (t) => {
  const host = await autoModern(t, { defaultLevel: 'high' })
  const created = host.createAgent('next-fixed-default-no-native-write', { effort: undefined })
  const selectCalls = countSelects(created.agent)
  await host.announceAgent(created.agent)
  const result = await host.runStep(created.agent, { claimed: [userMessage(TRIVIAL)] })
  assert.equal(result.config.reasoningEffort, 'high')
  assert.equal(selectCalls.length, 0, 'the fixed default belongs to capture, not native selection memory')
  assert.equal(created.selectionEvents.length, 0)
})

test('NEXT FR-040/076: native global Auto needs no plugin turn-end selection restoration', async (t) => {
  const host = await autoModern(t)
  const created = host.createAgent('next-native-auto-no-restore')
  const selectCalls = countSelects(created.agent)
  await host.announceAgent(created.agent)
  const first = await host.runStep(created.agent, { claimed: [userMessage(ENGINEERING)] })
  assert.equal(first.config.reasoningEffort, 'high')
  await settle()
  const second = await host.runStep(created.agent, { turn: 2, claimed: [userMessage(ENGINEERING)] })
  assert.equal(second.config.reasoningEffort, 'high')
  await settle()
  assert.equal(host.rawCurrent(created.agent).reasoningEffort, 'auto', 'the native global choice was already Auto')
  assert.equal(selectCalls.length, 0, 'scheduled Auto never writes concrete or Auto native selection')
  assert.equal(created.selectionEvents.length, 0)
})

test('NEXT FR-040/076: missing native selection plus default Auto has no turn-end Auto restoration', async (t) => {
  const host = await autoModern(t, { defaultLevel: 'auto' })
  const created = host.createAgent('next-default-auto-no-native-write', { effort: undefined })
  const selectCalls = countSelects(created.agent)
  await host.announceAgent(created.agent)
  const result = await host.runStep(created.agent, { claimed: [userMessage(TRIVIAL)] })
  assert.equal(result.config.reasoningEffort, 'low')
  assert.equal(selectCalls.length, 0, 'scheduled Auto must not be materialized at turn/end')
  assert.equal(created.selectionEvents.length, 0)
  assert.notEqual(host.rawCurrent(created.agent).reasoningEffort, 'auto')
  assert.equal(created.agent.session.projection('modelSelection').pending, null)
})

test('NEXT FR-040: a native Auto subagent stays Auto without any plugin select call', async (t) => {
  const host = await autoModern(t)
  const parent = await announced(host, 'next-native-auto-parent')
  await host.runStep(parent.agent, { claimed: [userMessage(TRIVIAL)] })
  const child = host.createAgent('next-native-auto-child', {
    effort: 'auto',
    pending: nativeAuto(),
    header: { origin: 'subagent', delegationDepth: 1, parentSession: parent.session.id },
  })
  const selectCalls = countSelects(child.agent)
  await host.announceAgent(child.agent)
  const result = await host.runStep(child.agent, { claimed: [userMessage(ENGINEERING)] })
  assert.equal(result.config.reasoningEffort, 'high')
  assert.equal(child.agent.model.current().reasoningEffort, 'auto')
  assert.equal(host.rawCurrent(child.agent).reasoningEffort, 'auto')
  assert.equal(selectCalls.length, 0)
  assert.equal(child.selectionEvents.length, 0)
})

test('NEXT FR-003: an unsupported explicit manual effort is still restored after safe omission', async (t) => {
  const host = await autoModern(t, {}, {
    modelInfo: { reasoning: { default: 'low', efforts: [{ id: 'low' }] } },
  })
  const created = await announced(host, 'next-manual-unsupported-restore', { effort: 'max' })
  const result = await host.runStep(created.agent, { claimed: [userMessage(ENGINEERING)] })
  assert.equal(result.config.reasoningEffort, undefined)
  assert.equal(created.agent.model.current().reasoningEffort, 'max')
  assert.deepEqual(created.selectionEvents.map((row) => row.reasoningEffort), ['max'],
    'only the explicit manual restoration may write native selection')
})

test('NEXT FR-043: manual parent history blocks an older scheduled delegation witness', async (t) => {
  const host = await autoModern(t)
  const parent = await announced(host, 'next-delegation-manual-parent')
  const automatic = await host.runStep(parent.agent, { claimed: [userMessage(ENGINEERING)] })
  assert.equal(automatic.config.reasoningEffort, 'high')

  parent.agent.model.select(nativeEffort('high'))
  const manual = await host.runStep(parent.agent, { turn: 2, claimed: [userMessage(TRIVIAL)] })
  assert.equal(manual.config.reasoningEffort, 'high')
  const child = await announced(host, 'next-delegation-manual-child', {
    effort: 'high',
    header: { origin: 'subagent', delegationDepth: 1, parentSession: parent.session.id },
  })

  parent.agent.model.select(nativeAuto())
  await host.runStep(parent.agent, { turn: 3, claimed: [userMessage(TRIVIAL)] })
  const inherited = await host.runStep(child.agent, { claimed: [userMessage(TRIVIAL)] })
  assert.equal(inherited.config.reasoningEffort, 'high',
    'the child was created from the intervening manual parent selection, not the older Auto high witness')
})

test('NEXT FR-043/074: pinned-default parent history blocks an older scheduled delegation witness', async (t) => {
  const host = await autoModern(t, { defaultLevel: 'high' })
  const id = 'next-delegation-default-parent'
  const parent = await announced(host, id)
  const automatic = await host.runStep(parent.agent, { claimed: [userMessage(ENGINEERING)] })
  assert.equal(automatic.config.reasoningEffort, 'high')

  const pinned = await announced(host, id, { effort: undefined, pending: null })
  const fixed = await host.runStep(pinned.agent, { turn: 2, claimed: [userMessage(TRIVIAL)] })
  assert.equal(fixed.config.reasoningEffort, 'high')
  const child = await announced(host, 'next-delegation-default-child', {
    effort: 'high',
    header: { origin: 'subagent', delegationDepth: 1, parentSession: id },
  })

  pinned.agent.model.select(nativeAuto())
  await host.runStep(pinned.agent, { turn: 3, claimed: [userMessage(TRIVIAL)] })
  const inherited = await host.runStep(child.agent, { claimed: [userMessage(TRIVIAL)] })
  assert.equal(inherited.config.reasoningEffort, 'high',
    'a pinned default is a hard boundary before the older Auto high witness')
})

test('NEXT FR-042: a continuous Auto parent era retains the nonblocking delegation positive control', async (t) => {
  // A deliberately low ramp: the gzip discount means the default 48k/128k rungs
  // would need ~100k tokens of high-entropy output to cross, and this control is
  // about the witness, not about calibrating the volume estimator.
  const host = await autoModern(t, { toolRamp: '1,2' })
  const parent = await announced(host, 'next-delegation-nonblocking-parent')
  const first = await host.runStep(parent.agent, { claimed: [userMessage(ENGINEERING)] })
  assert.equal(first.config.reasoningEffort, 'high')
  const child = await announced(host, 'next-delegation-nonblocking-child', {
    effort: 'high',
    header: { origin: 'subagent', delegationDepth: 1, parentSession: parent.session.id },
  })
  const next = await host.runStep(parent.agent, {
    turn: 2,
    claimed: [],
    // Advertised ranks are positional: this model's ladder is low/medium/high/max
    // → 1.5/3/4.5/6, so a single error step (evidence +1 → rank 5) still lands on
    // `high` and would equal the child seed. A bulky tool result adds the volume
    // channel (+1 → rank 6) so the witness really differs from the seed, which is
    // what this positive control is about.
    toolResult: toolResult('[exit code: 1] parent tool failed', true),
  })
  assert.equal(next.config.reasoningEffort, 'max', 'the newest Auto witness no longer matches the child seed')
  const scheduled = await host.runStep(child.agent, { claimed: [userMessage(ENGINEERING)] })
  assert.equal(scheduled.config.reasoningEffort, 'high')
  assert.ok(host.logs.some((line) => line.includes(child.agent.id) && line.includes('subagent inherited')),
    'a newer Auto step must not hide the matching witness within the same continuous Auto era')
})

async function customModelResolution(t, resolved) {
  const section = { providers: { gw: { models: [{ id: 'm' }] } } }
  const writes = []
  let resolveCalls = 0
  const settings = {
    describe: () => [{ ns: 'llm-pi-ai', base: section, user: {}, value: section, revision: 1 }],
    update: async (ns, patch, expectedRevision) => { writes.push({ ns, patch, expectedRevision }) },
  }
  const host = modern(t, {}, {
    autoApply: false,
    modelInfo: async () => { resolveCalls += 1; return resolved },
    services: new Map([['settings', settings]]),
  })
  const warnings = []
  const warn = host.ctx.logger.warn
  host.ctx.logger.warn = (message) => {
    warnings.push(String(message))
    warn(message)
  }
  host.apply(entry.Config({}))
  for (let index = 0; index < 20 && resolveCalls === 0; index += 1) await settle()
  await settle()
  assert.equal(resolveCalls, 1, 'the custom-model candidate must actually be resolved')
  return { writes, warnings }
}

test('NEXT FR-053: unresolved custom-model metadata never fabricates reasoning levels', async (t) => {
  for (const [name, resolved] of [['null', null], ['undefined', undefined]]) {
    await t.test(name, async (subtest) => {
      const { writes, warnings } = await customModelResolution(subtest, resolved)
      assert.equal(writes.length, 0, 'missing model information is not confirmation of missing reasoning')
      assert.ok(warnings.some((line) => line.includes('gw/m')),
        'the skipped candidate must leave an actionable diagnostic')
    })
  }
})

test('NEXT FR-050: resolved reasoning:null retains the established custom-model fill', async (t) => {
  const { writes } = await customModelResolution(t, { reasoning: null })
  assert.equal(writes.length, 1)
  assert.deepEqual(writes[0].patch.providers.gw.models[0].reasoningEfforts, { low: 'low', high: 'high', max: 'max' })
})

test('NEXT multi-level: a vendor id in allowedEfforts is reachable on the modern request path', async (t) => {
  const host = await autoModern(t, {
    allowedEfforts: ['low', 'vendor-3'],
    effortFallback: 'nearest-up',
  }, {
    modelInfo: {
      reasoning: {
        default: 'low',
        efforts: [{ id: 'low' }, { id: 'vendor-3' }, { id: 'max' }],
      },
    },
  })
  const created = host.createAgent('next-vendor-allow-list', { effort: 'auto', pending: nativeAuto() })
  await host.announceAgent(created.agent)
  const result = await host.runStep(created.agent, { claimed: [userMessage(ENGINEERING)] })
  assert.equal(result.config.reasoningEffort, 'vendor-3')
})

test('NEXT multi-level: an empty advertised/allow-list intersection fails closed', async (t) => {
  const host = await autoModern(t, { allowedEfforts: ['not-shipped'] }, {
    modelInfo: {
      reasoning: {
        default: 'low',
        efforts: [{ id: 'low' }, { id: 'vendor-3' }, { id: 'max' }],
      },
    },
  })
  const created = host.createAgent('next-vendor-empty-intersection', { effort: 'auto', pending: nativeAuto() })
  await host.announceAgent(created.agent)
  const result = await host.runStep(created.agent, { claimed: [userMessage(ENGINEERING)] })
  assert.equal(result.config.reasoningEffort, undefined)
  assert.equal(Object.hasOwn(result.config, 'reasoningEffort'), false,
    'empty intersection must not degrade into an unrestricted Auto choice')
  assert.ok(host.logs.some((line) => line.includes('no advertised level intersects allowedEfforts')))
})

test('NEXT multi-level: an explicit ultra default is honored when advertised', async (t) => {
  const host = await autoModern(t, { defaultLevel: 'ultra' }, {
    modelInfo: {
      reasoning: {
        default: 'low',
        efforts: [{ id: 'low' }, { id: 'high' }, { id: 'max' }, { id: 'ultra' }],
      },
    },
  })
  const created = host.createAgent('next-explicit-ultra-default', { effort: undefined })
  await host.announceAgent(created.agent)
  const result = await host.runStep(created.agent, { claimed: [userMessage(TRIVIAL)] })
  assert.equal(result.config.reasoningEffort, 'ultra')
})

test('NEXT normalized routing: an ordinary Auto top target uses this model\'s advertised ultra', async (t) => {
  // Positional ranks for low/high/max/ultra are 1.5/3/4.5/6, and engineering is
  // the internal anchor 4. A low ramp keeps the fixture about WHERE rank 6
  // lands (this model's top id, whatever it is called) instead of about the
  // default volume thresholds, which the gzip discount makes expensive to cross.
  const host = await autoModern(t, { toolRamp: '1,2' }, {
    modelInfo: {
      reasoning: {
        default: 'low',
        efforts: [{ id: 'low' }, { id: 'high' }, { id: 'max' }, { id: 'ultra' }],
      },
    },
  })
  const created = host.createAgent('next-normalized-auto-top', { effort: 'auto', pending: nativeAuto() })
  await host.announceAgent(created.agent)
  // Positional ranks for low/high/max/ultra are 1.5/3/4.5/6, and engineering is
  // the internal anchor 4 — one bulky tool result pushes the target to rank 6 so
  // the assertion really is "the TOP rung is this model's top id, whatever it is
  // called", not "rank 4 happens to be ultra".
  const result = await host.runStep(created.agent, {
    claimed: [userMessage(ENGINEERING)],
    toolResult: toolResult('parent tool failed while reading the file'),
  })
  assert.equal(result.config.reasoningEffort, 'ultra',
    'top rank 6 follows advertised order instead of stopping at the literal name max')
})

test('NEXT telemetry: the modern badge route exposes raw weighted fields', async (t) => {
  const routes = []
  const services = new Map([['webServer', {
    register(route) { routes.push(route); return () => {} },
  }]])
  const host = await autoModern(t, {}, { services })
  const created = host.createAgent('next-modern-raw-telemetry', { effort: 'auto', pending: nativeAuto() })
  await host.announceAgent(created.agent)
  await host.runStep(created.agent, { claimed: [userMessage(ENGINEERING)] })

  const route = routes.find((item) => item.path === '/effort-router/state')
  assert.ok(route, 'the real state route was registered')
  let body = ''
  await route.handler({ url: '/effort-router/state?view=badge&sessionId=next-modern-raw-telemetry' }, {
    writeHead() {},
    end(chunk) { body += chunk },
  })
  const badge = JSON.parse(body)
  assert.equal(badge.last.weightedErrors, 0)
  assert.equal(badge.last.weightedRepeats, 0)
  assert.equal(badge.last.weightedErrorsRaw, 0)
  assert.equal(badge.last.weightedRepeatsRaw, 0)
})

test('NEXT QualityContract-v1: explicit A/B applies only the assigned arm and exposes hashed observations', async (t) => {
  const routes = []
  const services = new Map([['webServer', {
    register(route) { routes.push(route); return () => {} },
  }]])
  // Space-separated on purpose: the volume estimator counts latin RUNS, so a
  // hyphenated marker would count as a single token and never cross a rung.
  const secretToolText = 'tool output must not enter the quality store'
  const host = await autoModern(t, {
    qualityMode: 'ab',
    qualityExperimentId: 'next-quality-host',
    qualityArms: JSON.stringify([
      { id: 'baseline', weight: 0 },
      // Two rungs so a short tool result crosses both (+2): engineering (4) + 2
      // = rank 6 = this model's TOP advertised id. The helper text is tiny on
      // purpose: the arm, not the volume calibration, is under test.
      { id: 'tool16k', weight: 1, toolRamp: [1, 2] },
    ]),
  }, {
    services,
    modelInfo: {
      reasoning: {
        default: 'l1',
        efforts: ['l1', 'l2', 'l3', 'l4', 'l5', 'ultra'].map((id) => ({ id })),
      },
    },
  })
  const created = host.createAgent('next-quality-host-raw-session', { effort: 'auto', pending: nativeAuto() })
  await host.announceAgent(created.agent)
  const result = await host.runStep(created.agent, {
    claimed: [userMessage(ENGINEERING)], toolResult: toolResult(secretToolText),
  })
  assert.equal(result.config.reasoningEffort, 'ultra', 'the sole assigned candidate raises tool volume to top rank')

  const route = routes.find((item) => item.path === '/effort-router/state')
  let body = ''
  await route.handler({ url: '/effort-router/state?view=quality&sessionId=next-quality-host-raw-session' }, {
    writeHead() {}, end(chunk) { body += chunk },
  })
  const quality = JSON.parse(body)
  assert.equal(quality.contract, 'QualityContract-v1')
  assert.equal(quality.enabled, true)
  assert.equal(quality.records[0].arm, 'tool16k')
  assert.equal(quality.records[0].actualEffort, 'ultra')
  assert.match(quality.records[0].parentHash, /^[a-f0-9]{64}$/)
  assert.equal(body.includes(secretToolText), false)
  assert.equal(body.includes('next-quality-host-raw-session'), false)
})

test('NEXT QualityContract-v1: observe mode records only the deterministic baseline', async (t) => {
  const routes = []
  const services = new Map([['webServer', {
    register(route) { routes.push(route); return () => {} },
  }]])
  const host = await autoModern(t, {
    qualityMode: 'observe',
    qualityExperimentId: 'next-quality-observe',
    qualityArms: JSON.stringify([
      { id: 'baseline', weight: 1 },
      { id: 'unused-candidate', weight: 1, toolRamp: [1] },
    ]),
  }, { services })
  const created = host.createAgent('next-quality-observe-session', { effort: 'auto', pending: nativeAuto() })
  await host.announceAgent(created.agent)
  const result = await host.runStep(created.agent, {
    claimed: [userMessage(ENGINEERING)], toolResult: toolResult('clean observation'),
  })
  assert.equal(result.config.reasoningEffort, 'high', 'observe never applies candidate scheduling overrides')
  const route = routes.find((item) => item.path === '/effort-router/state')
  let body = ''
  await route.handler({ url: '/effort-router/state?view=quality&sessionId=next-quality-observe-session' }, {
    writeHead() {}, end(chunk) { body += chunk },
  })
  const quality = JSON.parse(body)
  assert.equal(quality.enabled, true)
  assert.equal(quality.records.length, 1)
  assert.equal(quality.records[0].arm, 'baseline')
  assert.equal(quality.records[0].actualEffort, 'high')
})

test('NEXT QualityContract-v1: default off exposes no experiment observations', async (t) => {
  const routes = []
  const services = new Map([['webServer', {
    register(route) { routes.push(route); return () => {} },
  }]])
  const host = await autoModern(t, {}, { services })
  const created = host.createAgent('next-quality-default-off', { effort: 'auto', pending: nativeAuto() })
  await host.announceAgent(created.agent)
  await host.runStep(created.agent, { claimed: [userMessage(ENGINEERING)] })
  const route = routes.find((item) => item.path === '/effort-router/state')
  let body = ''
  await route.handler({ url: '/effort-router/state?view=quality&sessionId=next-quality-default-off' }, {
    writeHead() {}, end(chunk) { body += chunk },
  })
  assert.deepEqual(JSON.parse(body), { contract: 'QualityContract-v1', enabled: false, records: [] })
})
