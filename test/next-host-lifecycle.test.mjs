import './test-profile.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import {
  createModernHost,
  loadApplyForRuntime,
  setTestRuntimeVersion,
} from './helpers/host-0.2.2-harness.mjs'

const entry = await loadApplyForRuntime('0.2.2-rc.3')
const settle = async () => {
  for (let index = 0; index < 5; index += 1) await new Promise((resolve) => setImmediate(resolve))
}

function lifecycleHost(t, options = {}) {
  setTestRuntimeVersion('0.2.2-rc.3')
  const routes = new Map()
  const services = options.services || new Map()
  services.set('webServer', {
    register({ path, handler }) {
      routes.set(path, handler)
      return () => routes.delete(path)
    },
  })
  const host = createModernHost({
    apply: entry.apply,
    config: entry.Config({}),
    services,
    llm: options.llm,
  })
  t.after(() => host.dispose())
  const asJson = async (query) => {
    const handler = routes.get('/effort-router/state')
    assert.equal(typeof handler, 'function', 'the modern host registered the read-only state route')
    let body
    const res = {
      statusCode: 200,
      setHeader() {},
      writeHead(status) { this.statusCode = status; return this },
      end(chunk) { body = JSON.parse(String(chunk)); return this },
    }
    await handler({ url: '/effort-router/state' + query }, res)
    assert.equal(res.statusCode, 200)
    return body
  }
  return { host, asJson }
}

test('NEXT lifecycle: an empty live anchors projection never rereads the stored full history', async (t) => {
  let storedReads = 0
  const live = { id: 'live-empty', header: {}, deriveMessages: () => [] }
  const services = new Map([
    ['sessions', { get: (id) => id === live.id ? live : undefined, list: () => [live] }],
    ['sessionProjections', {
      stateOf(session, name) {
        assert.equal(session, live)
        assert.equal(name, 'effortRouterAnchors')
        return { stateVersion: 1, anchors: {} }
      },
      cachedSnapshot() { return null },
      register() { return () => {} },
    }],
    ['sessionQuery', {
      async readSession(id) {
        assert.equal(id, live.id)
        storedReads += 1
        return {
          events: [
            { type: 'request/header', data: { header: { config: { provider: 'gw', model: 'thinker', reasoningEffort: 'low' } } } },
            { type: 'tool/call', data: { callId: 'stale-stored-call' } },
          ],
        }
      },
    }],
  ])
  const { asJson } = lifecycleHost(t, { services })

  const first = await asJson('?sessionId=live-empty&view=anchors')
  const second = await asJson('?sessionId=live-empty&view=anchors')
  const third = await asJson('?sessionId=live-empty&view=anchors')

  assert.equal(storedReads, 0, 'a live empty table is authoritative; polling must not fold the stored log')
  for (const body of [first, second, third]) {
    assert.deepEqual(body.anchors, {}, 'the live empty projection must not expose stale stored anchors')
    assert.equal(body.anchorsResolved, 'session')
    assert.equal(body.anchorsError, null)
  }
})

test('NEXT lifecycle: custom-model sync coalesces an event burst behind a slow resolver', async (t) => {
  const user = { providers: { acme: { models: [{ id: 'owned' }] } } }
  const base = { providers: {} }
  let releaseFirst
  const firstResolve = new Promise((resolve) => { releaseFirst = resolve })
  let resolveCalls = 0
  let describeCalls = 0
  let writes = 0
  const settings = {
    describe() {
      describeCalls += 1
      return [{ ns: 'llm-pi-ai', base, user, value: user, revision: 1 }]
    },
    async update() { writes += 1 },
  }
  const llm = {
    adapters: new Map(),
    async resolveModelInfo(provider, model) {
      assert.equal(provider, 'acme')
      assert.equal(model, 'owned')
      resolveCalls += 1
      if (resolveCalls === 1) await firstResolve
      return { reasoning: { efforts: [{ id: 'low' }, { id: 'high' }] } }
    },
  }
  const { host } = lifecycleHost(t, { services: new Map([['settings', settings]]), llm })
  await settle()
  assert.equal(resolveCalls, 1, 'the startup sync is blocked inside the first capability read')

  for (let index = 0; index < 20; index += 1) {
    await host.emit('settings/document-updated', 'llm-pi-ai')
  }
  releaseFirst()
  await settle()

  assert.equal(describeCalls, 2, 'the burst needs only the in-flight pass and one final latest-state pass')
  assert.equal(resolveCalls, 2, 'twenty events must not become twenty identical capability scans')

  await host.emit('settings/document-updated', 'llm-pi-ai')
  await settle()
  assert.equal(describeCalls, 3, 'a later event after the burst still starts a fresh pass')
  assert.equal(resolveCalls, 3)
  assert.equal(writes, 0, 'the user-owned model remains untouched')
})

test('NEXT lifecycle: missing user-owned metadata is silent, but an explicit empty efforts table warns exactly once', async (t) => {
  const user = {
    providers: {
      acme: {
        models: [
          { id: 'metadata-missing' },
          { id: 'explicit-empty' },
        ],
      },
    },
  }
  const settings = {
    describe: () => [{ ns: 'llm-pi-ai', base: { providers: {} }, user, value: user, revision: 1 }],
    async update() { throw new Error('a user-owned diagnostic must not write settings') },
  }
  const llm = {
    adapters: new Map(),
    async resolveModelInfo(_provider, model) {
      if (model === 'metadata-missing') return null
      assert.equal(model, 'explicit-empty')
      return { reasoning: { efforts: [] } }
    },
  }
  const { host } = lifecycleHost(t, { services: new Map([['settings', settings]]), llm })
  await settle()

  const expected = '[effort-router] custom model acme/explicit-empty has no reasoning levels; '
    + 'it stays user-owned (declare reasoningEfforts explicitly to enable Auto)'
  assert.equal(host.logs.filter((line) => line === expected).length, 1)
  assert.equal(host.logs.filter((line) => line.includes('acme/metadata-missing')).length, 0,
    'null means metadata is unavailable, not confirmed zero reasoning levels')

  await host.emit('settings/document-updated', 'llm-pi-ai')
  await settle()
  assert.equal(host.logs.filter((line) => line === expected).length, 1,
    'the confirmed empty-table diagnostic remains one-shot')
  assert.equal(host.logs.filter((line) => line.includes('acme/metadata-missing')).length, 0)
})
