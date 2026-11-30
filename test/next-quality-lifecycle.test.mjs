import './test-profile.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  ENGINEERING,
  createModernHost,
  loadApplyForRuntime,
  setTestRuntimeVersion,
  toolResult,
  userMessage,
} from './helpers/host-0.2.2-harness.mjs'

const entry = await loadApplyForRuntime('0.2.2-rc.3')
let driverSequence = 0

const ARMS = JSON.stringify([
  { id: 'baseline', weight: 1 },
  { id: 'candidate', weight: 0, toolRamp: [1] },
])

function qualityConfig(extra = {}) {
  return entry.Config({
    qualityMode: 'observe',
    qualityExperimentId: 'next-quality-lifecycle',
    qualityArms: ARMS,
    qualityHorizonSteps: 2,
    ...extra,
  })
}

async function readQuality(routes) {
  const route = routes.find((item) => item.path === '/effort-router/state')
  assert.ok(route, 'the public quality route was registered')
  let body = ''
  await route.handler({ url: '/effort-router/state?view=quality' }, {
    writeHead() {},
    end(chunk) { body += chunk },
  })
  return JSON.parse(body).records
}

function assistantText(text = 'no tool call in this step') {
  return { role: 'assistant', content: [{ type: 'text', text }] }
}

async function modernDriver(t, config = {}) {
  setTestRuntimeVersion('0.2.2-rc.3')
  const dir = mkdtempSync(join(tmpdir(), 'er-next-quality-modern-'))
  const routes = []
  const services = new Map([
    ['profileContext', { name: 'next-quality-modern', dir }],
    ['webServer', { register(route) { routes.push(route); return () => {} } }],
  ])
  const host = createModernHost({
    apply: entry.apply,
    config: qualityConfig(config),
    services,
  })
  t.after(() => host.dispose())
  await host.primeCapability()
  const id = `next-quality-modern-${++driverSequence}`
  const { agent } = host.createAgent(id, {
    effort: 'auto',
    pending: { provider: 'gw', model: 'thinker', reasoningEffort: 'auto' },
  })
  await host.announceAgent(agent)
  return {
    file: join(dir, '.effort-router', 'quality.json'),
    agent,
    host,
    records: () => readQuality(routes),
    run(steps) { return host.runContinuousTurn(agent, { turn: 1, steps }) },
  }
}

/** Public 0.1.x-style interceptor seam: no modern model/pre-step wrappers. */
function legacyDriver(t, config = {}) {
  setTestRuntimeVersion('0.2.1-rc.5')
  const dir = mkdtempSync(join(tmpdir(), 'er-next-quality-legacy-'))
  const routes = []
  const listeners = new Map()
  const disposers = []
  const services = new Map([
    ['profileContext', { name: 'next-quality-legacy', dir }],
    ['webServer', { register(route) { routes.push(route); return () => {} } }],
    ['llm', {
      adapters: new Map(),
      async resolveModelInfo() {
        return { reasoning: { efforts: [{ id: 'off' }, { id: 'low' }, { id: 'high' }, { id: 'max' }] } }
      },
    }],
  ])
  const emit = (name, ...args) => {
    for (const listener of [...(listeners.get(name) || [])]) listener(...args)
  }
  const ctx = {
    logger: { info() {}, warn() {} },
    get(name) {
      const found = services.get(name)
      if (!found) throw new Error('no service ' + name)
      return found
    },
    on(name, listener) {
      const rows = listeners.get(name) || []
      rows.push(listener)
      listeners.set(name, rows)
      return () => {
        const index = rows.indexOf(listener)
        if (index >= 0) rows.splice(index, 1)
      }
    },
    effect(fn) {
      const dispose = fn()
      if (typeof dispose === 'function') disposers.push(dispose)
    },
    inject(names, fn) {
      if (names.some((name) => !services.has(name))) return () => {}
      const scope = Object.fromEntries(names.map((name) => [name, services.get(name)]))
      scope.effect = ctx.effect
      const dispose = fn(scope)
      if (typeof dispose === 'function') disposers.push(dispose)
      return typeof dispose === 'function' ? dispose : () => {}
    },
  }
  entry.apply(ctx, qualityConfig(config))
  t.after(() => {
    for (const dispose of disposers.reverse()) dispose()
  })
  const onRequest = listeners.get('agent/request')?.[0]
  assert.equal(typeof onRequest, 'function', 'legacy agent/request interceptor registered')
  const id = `next-quality-legacy-${++driverSequence}`
  const events = []
  const messages = [userMessage(ENGINEERING)]
  const session = {
    id,
    header: {},
    get seq() { return events.length },
    deriveMessages: () => [...messages],
    append(type, data) {
      const event = { seq: events.length + 1, type, data }
      events.push(event)
      emit('session/event', session, event)
      return event
    },
  }
  const agent = { id, sessionId: id, session }
  return {
    file: join(dir, '.effort-router', 'quality.json'),
    agent,
    records: () => readQuality(routes),
    async run(steps) {
      session.append('turn/start', { turn: 1 })
      for (let index = 0; index < steps.length; index += 1) {
        const spec = steps[index] || {}
        const step = index + 1
        session.append('step/start', { turn: 1, step })
        await onRequest({ agent, turn: 1, step }, async () => ({
          provider: 'gw', model: 'thinker', reasoningEffort: 'auto',
        }))
        messages.push(spec.assistantMessage || assistantText(), ...(spec.toolResults || []))
        session.append('step/end', { turn: 1, step })
      }
      session.append('turn/end', { turn: 1 })
    },
  }
}

for (const kind of ['modern', 'legacy']) {
  test(`QualityContract-v1 ${kind}: a later-step tool error finalizes the earlier assignment inside H`, async (t) => {
    const driver = kind === 'modern' ? await modernDriver(t) : legacyDriver(t)
    await driver.run([
      { assistantMessage: assistantText() },
      { toolResults: [toolResult('failure after the first decision', true, 'quality-error')] },
    ])
    const rows = await driver.records()
    const first = rows.filter((row) => row.decisionStep === 1)
    assert.equal(first.length, 1, 'the first assignment is finalized in place, not duplicated')
    assert.equal(first[0].status, 'error', 'the later tool result belongs to the earlier decision window')
    assert.equal(first[0].toolCalls, 1)
    assert.equal(first[0].toolErrors, 1)
  })

  test(`QualityContract-v1 ${kind}: a same-step post-decision tool error finalizes the assignment`, async (t) => {
    const driver = kind === 'modern' ? await modernDriver(t) : legacyDriver(t)
    await driver.run([
      { toolResults: [toolResult('failure after the decision in the same step', true, 'quality-same-step')] },
    ])
    const rows = await driver.records()
    assert.equal(rows.length, 1, 'the same-step outcome updates the original assignment in place')
    assert.equal(rows[0].decisionStep, 1)
    assert.equal(rows[0].status, 'error')
    assert.equal(rows[0].toolCalls, 1)
    assert.equal(rows[0].toolErrors, 1)
  })

  test(`QualityContract-v1 ${kind}: a closed H window without tool calls is censored`, async (t) => {
    const driver = kind === 'modern' ? await modernDriver(t) : legacyDriver(t)
    await driver.run([
      { assistantMessage: assistantText() },
      { assistantMessage: assistantText() },
    ])
    const rows = await driver.records()
    const first = rows.find((row) => row.decisionStep === 1)
    assert.ok(first, 'the assignment remains visible when its window closes')
    assert.equal(first.status, 'censored')
    assert.equal(first.toolCalls, 0)
    assert.equal(first.toolErrors, 0)
  })
}

for (const kind of ['modern', 'legacy']) {
  test(`QualityContract-v1 ${kind}: a tool error outside H cannot reopen a censored assignment`, async (t) => {
    const driver = kind === 'modern'
      ? await modernDriver(t, { qualityHorizonSteps: 1 })
      : legacyDriver(t, { qualityHorizonSteps: 1 })
    await driver.run([
      { assistantMessage: assistantText() },
      { assistantMessage: assistantText() },
      { toolResults: [toolResult('too late for the first decision', true, 'quality-late-error')] },
    ])
    const first = (await driver.records()).filter((row) => row.decisionStep === 1)
    assert.equal(first.length, 1)
    assert.equal(first[0].status, 'censored')
    assert.equal(first[0].toolCalls, 0)
    assert.equal(first[0].toolErrors, 0)
  })
}

test('QualityContract-v1 modern: equal steps in different turns have unique assignment ids', async (t) => {
  const driver = await modernDriver(t)
  await driver.host.runStep(driver.agent, {
    turn: 1,
    step: 1,
    claimed: [userMessage(ENGINEERING)],
    assistantMessage: assistantText(),
  })
  await driver.host.runStep(driver.agent, {
    turn: 2,
    step: 1,
    claimed: [userMessage(ENGINEERING)],
    assistantMessage: assistantText(),
  })
  const rows = await driver.records()
  assert.equal(rows.length, 2)
  assert.equal(new Set(rows.map((row) => row.id)).size, 2,
    'turn/generation/event watermark must distinguish otherwise identical session+step assignments')
})

test('QualityContract-v1 modern: every assignment carries its frozen config identity', async (t) => {
  const first = await modernDriver(t)
  await first.run([{ assistantMessage: assistantText() }])
  const firstRows = await first.records()

  const second = await modernDriver(t, {
    qualityArms: JSON.stringify([
      { id: 'baseline', weight: 1 },
      { id: 'candidate', weight: 0, toolRamp: [2] },
    ]),
  })
  await second.run([{ assistantMessage: assistantText() }])
  const secondRows = await second.records()

  assert.equal(typeof firstRows[0].configVersion, 'string')
  assert.ok(firstRows[0].configVersion.length > 0, 'contract version alone cannot identify the experiment configuration')
  assert.equal(typeof secondRows[0].configVersion, 'string')
  assert.notEqual(firstRows[0].configVersion, secondRows[0].configVersion,
    'different arm configurations under one experiment id must not share an anonymous config identity')
})
