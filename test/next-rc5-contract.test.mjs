import './test-profile.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import {
  ENGINEERING,
  TRIVIAL,
  createModernHost,
  loadApplyForRuntime,
  loadRuntimeWithAppBoot,
  setTestRuntimeVersion,
  userMessage,
} from './helpers/host-0.2.2-harness.mjs'
import { createSignals } from '../lib/signals.js'
import { normalizePolicyConfig } from '../lib/policy.js'

const RC3 = '0.2.2-rc.3'
const RC5 = '0.2.2-rc.5'
const runtime = await loadRuntimeWithAppBoot()
const entries = new Map()

async function entryFor(version) {
  if (!entries.has(version)) entries.set(version, await loadApplyForRuntime(version))
  return entries.get(version)
}

/**
 * Minimal rc.5 projection registry face. The registry itself deliberately has
 * no stateOf/cachedSnapshot: only the awaited retained handle may read state.
 * The existing modern loop fixture remains unchanged; this supplies its service.
 */
function createRc5ProjectionRegistry() {
  let definition
  let handle
  let handleReads = 0
  let disposeCalls = 0
  let registration
  const registry = {
    register(next) {
      assert.equal(definition, undefined, 'this fixture owns one projection registration')
      definition = next
      registration = Promise.resolve().then(() => {
        const stateOf = (session) => {
          handleReads += 1
          let state = definition.init(session.header, 0)
          for (const event of session.snapshotEvents()) state = definition.apply(state, event)
          return state
        }
        handle = {
          stateOf,
          readerFor(session) { return () => stateOf(session) },
          async dispose() { disposeCalls += 1 },
        }
        return handle
      })
      return registration
    },
  }
  return {
    registry,
    get registration() { return registration },
    get handle() { return handle },
    get handleReads() { return handleReads },
    get disposeCalls() { return disposeCalls },
  }
}

async function createContractHost(t, version, config = {}, options = {}) {
  setTestRuntimeVersion(version)
  const entry = await entryFor(version)
  const projection = createRc5ProjectionRegistry()
  const routes = new Map()
  const services = new Map([
    ['sessionProjections', projection.registry],
    ['webServer', {
      register(route) {
        routes.set(route.path, route.handler)
        return () => routes.delete(route.path)
      },
    }],
  ])
  const host = createModernHost({
    apply: entry.apply,
    config: entry.Config(config),
    services,
    ...options,
  })
  t.after(async () => {
    host.dispose()
    const handle = projection.registration ? await projection.registration : undefined
    if (handle) {
      await handle.dispose()
      assert.equal(projection.disposeCalls, 1)
    } else {
      assert.equal(projection.disposeCalls, 0, 'a rejected runtime never acquired a projection handle')
    }
  })
  await projection.registration
  return {
    host,
    projection,
    async query(path) {
      const handler = routes.get(new URL(path, 'http://localhost').pathname)
      assert.equal(typeof handler, 'function', 'exact read-only route is registered')
      let status
      let text
      const res = {
        writeHead(code) { status = code },
        end(body) { text = body },
      }
      await handler({ url: path }, res)
      return { status, body: JSON.parse(text) }
    },
  }
}

async function createLoopOnlyHost(t, version, config = {}, options = {}) {
  setTestRuntimeVersion(version)
  const entry = await entryFor(version)
  const host = createModernHost({ apply: entry.apply, config: entry.Config(config), ...options })
  t.after(() => host.dispose())
  return host
}

async function announced(host, ...args) {
  const created = host.createAgent(...args)
  await host.announceAgent(created.agent)
  return created
}

test('RC5 runtime gate certifies the installed modern contract explicitly', () => {
  assert.equal(runtime.runtimeContractOf(RC5), 'modern')
})

test('RC5 signals use scoped snapshot(session, keys) and preserve unavailable versus present-empty', async () => {
  const calls = []
  const stateByKey = {
    contextPressure: {},
    // Real tokenUsage projection schema (dsh-token-meter stateVersion 2):
    // totals carries the four counters; there is no used/limit pair.
    tokenUsage: { totals: { uncachedInputTokens: 6, outputTokens: 4 } },
    // A projection whose value is unavailable is absent, not a synthetic {}.
    todos: undefined,
  }
  const projections = {
    snapshot(session, keys) {
      calls.push({ session, keys })
      return Object.fromEntries(keys.filter((key) => stateByKey[key] !== undefined).map((key) => [key, stateByKey[key]]))
    },
    // Legacy traps make any accidental registry.stateOf regression visible.
    stateOf() { throw new Error('rc.5 has no registry stateOf') },
    cachedSnapshot() { throw new Error('rc.5 has no registry cachedSnapshot') },
  }
  const session = {
    id: 'rc5-scoped-signals',
    header: {},
    deriveMessages() { return [] },
    snapshotEvents() { return [] },
  }
  const agent = { session }
  const signals = createSignals({
    config: () => normalizePolicyConfig({}),
    logger: { info() {}, warn() {} },
    projections,
  }).collect(agent, { turn: 1 })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].session, session)
  assert.deepEqual(calls[0].keys, ['contextPressure', 'tokenUsage', 'todos'])
  assert.equal(signals.projectionsAvailable, true)
  assert.equal(signals.tokenUsageAvailable, true)
  assert.equal(signals.sessionTokens, 10)
  assert.equal(signals.contextPressureAvailable, true, 'present-empty remains present')
  assert.equal(signals.todosAvailable, false, 'unavailable remains unavailable')
})

test('RC5 projection contract consumes awaited handle.stateOf without registry stateOf/cachedSnapshot', async (t) => {
  // Exercise the changed service face independently of the separate rc.5
  // version-gate failure; the AgentLoop seam is identical for this assertion.
  const { host, projection, query } = await createContractHost(t, RC3)
  assert.equal('stateOf' in projection.registry, false)
  assert.equal('cachedSnapshot' in projection.registry, false)
  await announced(host, 'rc5-projection-handle')

  const response = await query('/effort-router/state?view=anchors&sessionId=rc5-projection-handle')
  assert.ok(projection.handleReads > 0, 'live anchors come from the awaited retained handle')
  assert.equal(response.status, 200)
  assert.equal(response.body.ok, true)
  assert.equal(response.body.anchorsError, null)
  assert.equal(typeof response.body.anchors, 'object')
  assert.ok(projection.handleReads > 0)
})

test('RC5 public modern seam schedules Auto without writing a native selection', async (t) => {
  const { host } = await createContractHost(t, RC5)
  const created = await announced(host, 'rc5-modern-auto', {
    effort: 'auto',
    pending: { provider: 'gw', model: 'thinker', reasoningEffort: 'auto' },
  })
  const result = await host.runStep(created.agent, { claimed: [userMessage(ENGINEERING)] })
  assert.equal(result.kind, undefined, 'agent/pre-step enters with the captured modelSelection')
  assert.equal(result.config.reasoningEffort, 'high')
  assert.equal(host.rawCurrent(created.agent).reasoningEffort, 'auto')
  assert.deepEqual(created.selectionEvents, [])
})

test('Depth-2 parentSession chain preserves concrete inherited effort without ownerAgent', async (t) => {
  // rc.5 persists direct parentSession and delegationDepth=parent+1 on every
  // child. The plugin needs that chain, not the runtime owner renamed ownerAgent.
  const host = await createLoopOnlyHost(t, RC3)
  const root = await announced(host, 'rc5-lineage-root', {
    effort: 'auto',
    pending: { provider: 'gw', model: 'thinker', reasoningEffort: 'auto' },
  })
  await host.runStep(root.agent, { claimed: [userMessage(ENGINEERING)] })
  const child = await announced(host, 'rc5-lineage-child', {
    effort: 'high',
    header: { origin: 'subagent', delegationDepth: 1, parentSession: root.agent.id },
  })
  const grandchild = await announced(host, 'rc5-lineage-grandchild', {
    effort: 'high',
    header: { origin: 'subagent', delegationDepth: 2, parentSession: child.agent.id },
  })
  const childResult = await host.runStep(child.agent, { claimed: [userMessage(ENGINEERING)] })
  const grandchildResult = await host.runStep(grandchild.agent, { claimed: [userMessage(ENGINEERING)] })
  assert.equal(childResult.config.reasoningEffort, 'high')
  assert.equal(grandchildResult.config.reasoningEffort, 'high')
  assert.equal(host.rawCurrent(grandchild.agent).reasoningEffort, 'high')
})

test('RC5 disabled modern host neither strips unsupported manual effort nor injects Auto or schedules', async (t) => {
  const host = await createLoopOnlyHost(t, RC3, { enabled: false }, {
    modelInfo: { reasoning: { default: 'low', efforts: [{ id: 'low' }] } },
  })
  await host.primeCapability({ effort: 'low' })
  const adapter = host.llm.adapters.get('gw')
  const info = await adapter.resolveModelInfo('gw', 'thinker')
  assert.deepEqual(info.reasoning.efforts.map((row) => row.id), ['low'], 'disabled does not inject Auto')

  const created = await announced(host, 'rc5-disabled-manual', { effort: 'max' })
  const result = await host.runStep(created.agent, { claimed: [userMessage(ENGINEERING)] })
  assert.equal(result.config.reasoningEffort, 'max', 'disabled returns the native manual selection untouched')
  assert.equal(host.rawCurrent(created.agent).reasoningEffort, 'max')
  assert.deepEqual(created.selectionEvents, [], 'disabled performs no native restore/select write')
  assert.equal(host.logs.filter((line) => line.includes(created.agent.id) && line.includes('rank ')).length, 0)
})
