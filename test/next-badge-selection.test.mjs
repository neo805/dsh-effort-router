import test, { before } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { build } from 'esbuild'
import {
  createModernHost,
  loadApplyForRuntime,
  setTestRuntimeVersion,
  userMessage,
} from './helpers/host-0.2.2-harness.mjs'

// Test-first contract for native-selection display and decision invalidation.
// Client modules are bundled in memory; this file never builds lib/client.js.
const ROOT = fileURLToPath(new URL('../', import.meta.url))
const entry = await loadApplyForRuntime('0.2.2-alpha.2')
let Badge
let clientApply
let sameBadgeState

const reactRuntimePlugin = {
  name: 'minimal-react-runtime',
  setup(builder) {
    builder.onResolve({ filter: /^react$/ }, () => ({ path: 'react', namespace: 'test-react' }))
    builder.onResolve({ filter: /^react\/jsx-runtime$/ }, () => ({ path: 'jsx', namespace: 'test-react' }))
    builder.onLoad({ filter: /.*/, namespace: 'test-react' }, (args) => ({
      loader: 'js',
      contents: args.path === 'react'
        ? `const runtime = () => globalThis.__effortRouterBadgeReact
           export function useState(...args) { return runtime().useState(...args) }
           export function useEffect(...args) { return runtime().useEffect(...args) }`
        : `export const Fragment = Symbol('Fragment')
           export function jsx(type, props) { return { type, props } }
           export const jsxs = jsx`,
    }))
  },
}

const indexSurfacePlugin = {
  name: 'index-surface-doubles',
  setup(builder) {
    builder.onResolve({ filter: /^\.\/(trajectory|annotations|styles|locales)$/ }, (args) => {
      if (args.importer !== join(ROOT, 'src/client/index.tsx')) return null
      return { path: args.path, namespace: 'index-surface' }
    })
    builder.onLoad({ filter: /.*/, namespace: 'index-surface' }, (args) => {
      const sources = {
        './trajectory': 'export function startTrajectoryDecorator() { return () => {} }',
        './annotations': `export const ROUTE_KIND = 'effort-router-route'
          export function RouteRow() { return null }
          export const routeRowDefinition = { kind: ROUTE_KIND }`,
        './styles': 'export function ensureStyles() { return () => {} }',
        './locales': `export const NS = 'effort-router'
          export const en = {}
          export const zh = {}`,
      }
      return { loader: 'js', contents: sources[args.path] }
    })
  },
}

before(async () => {
  const result = await build({
    entryPoints: [join(ROOT, 'src/client/Badge.tsx')],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'neutral',
    target: 'node22',
    jsx: 'automatic',
    plugins: [reactRuntimePlugin],
    logLevel: 'silent',
  })
  const source = result.outputFiles[0].text
  const badgeModule = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'))
  Badge = badgeModule.Badge
  const indexResult = await build({
    entryPoints: [join(ROOT, 'src/client/index.tsx')],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'neutral',
    target: 'node22',
    jsx: 'automatic',
    plugins: [reactRuntimePlugin, indexSurfacePlugin],
    logLevel: 'silent',
  })
  const indexSource = indexResult.outputFiles[0].text
  ;({ apply: clientApply } = await import('data:text/javascript;base64,' + Buffer.from(indexSource).toString('base64')))
  ;({ sameBadgeState } = await import('../src/client/badge-state.js'))
})

function installGlobals(t, values) {
  const saved = Object.entries(values).map(([key, value]) => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true })
    return { key, descriptor }
  })
  t.after(() => {
    for (const { key, descriptor } of saved.reverse()) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else delete globalThis[key]
    }
  })
}

function deferredFetch() {
  const requests = []
  const fetch = (url, options = {}) => {
    let resolve
    let reject
    const promise = new Promise((res, rej) => { resolve = res; reject = rej })
    requests.push({
      url: String(url),
      signal: options.signal,
      resolve,
      reject,
      respond(payload) { resolve({ ok: true, json: async () => payload }) },
    })
    return promise
  }
  return { fetch, requests }
}

function fakeTimers() {
  let nextId = 1
  const timers = new Map()
  return {
    setTimeout(callback, delay = 0) {
      const id = nextId++
      timers.set(id, { callback, delay })
      return id
    },
    clearTimeout(id) { timers.delete(id) },
    size() { return timers.size },
    runNext() {
      const next = timers.entries().next()
      if (next.done) return false
      const [id, timer] = next.value
      timers.delete(id)
      timer.callback()
      return true
    },
  }
}

function publicSessionStreams() {
  const subscriptions = []
  function subscribe(kind, request, signal) {
    const subscription = { kind, request, signal, queue: [], wake: null, closed: false }
    const close = () => {
      if (subscription.closed) return
      subscription.closed = true
      subscription.wake?.()
    }
    subscription.close = close
    subscriptions.push(subscription)
    signal?.addEventListener('abort', close, { once: true })
    return (async function* () {
      try {
        while (!subscription.closed) {
          if (subscription.queue.length === 0) {
            await new Promise((resolve) => { subscription.wake = resolve })
            subscription.wake = null
            continue
          }
          yield subscription.queue.shift()
        }
      } finally {
        close()
      }
    }())
  }
  return {
    session: {
      observeProjections(request, signal) { return subscribe('projections', request, signal) },
      observeEvent(request, signal) { return subscribe('event', request, signal) },
    },
    subscriptions,
    emit(kind, frame) {
      for (const subscription of subscriptions) {
        if (subscription.kind !== kind || subscription.closed) continue
        subscription.queue.push(frame)
        subscription.wake?.()
      }
    },
    active(sessionId) {
      return subscriptions.filter((subscription) => !subscription.closed
        && !subscription.signal?.aborted
        && (!sessionId || subscription.request.sessionId === sessionId
          || subscription.request.address?.sessionId === sessionId))
    },
    closeAll() {
      for (const subscription of subscriptions) subscription.close()
    },
  }
}

async function flushPromises() {
  await new Promise((resolve) => setImmediate(resolve))
  await Promise.resolve()
}

function textOf(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  return textOf(node.props && node.props.children)
}

function createHookRuntime(Component) {
  const states = []
  const effects = []
  let props
  let output = null
  let stateCursor = 0
  let effectCursor = 0
  let pendingEffects = []
  let rendering = false
  let runningEffects = false
  let dirty = false
  let alive = true

  function render(nextProps = props) {
    if (!alive) return
    props = nextProps
    stateCursor = 0
    effectCursor = 0
    pendingEffects = []
    rendering = true
    globalThis.__effortRouterBadgeReact = runtime
    try { output = Component(props) } finally {
      rendering = false
      delete globalThis.__effortRouterBadgeReact
    }
    runningEffects = true
    for (const pending of pendingEffects) {
      const previous = effects[pending.index]
      if (previous && typeof previous.cleanup === 'function') previous.cleanup()
      const cleanup = pending.create()
      effects[pending.index] = { deps: pending.deps, cleanup }
    }
    runningEffects = false
    if (dirty) {
      dirty = false
      render()
    }
  }

  const runtime = {
    useState(initial) {
      const index = stateCursor++
      if (index >= states.length) states[index] = typeof initial === 'function' ? initial() : initial
      const setState = (value) => {
        if (!alive) return
        const next = typeof value === 'function' ? value(states[index]) : value
        if (Object.is(next, states[index])) return
        states[index] = next
        if (rendering || runningEffects) dirty = true
        else render()
      }
      return [states[index], setState]
    },
    useEffect(create, deps) {
      const index = effectCursor++
      const previous = effects[index]
      const changed = !previous || !deps || !previous.deps || deps.length !== previous.deps.length
        || deps.some((value, i) => !Object.is(value, previous.deps[i]))
      if (changed) pendingEffects.push({ index, create, deps })
    },
  }

  return {
    render,
    text: () => textOf(output),
    unmount() {
      if (!alive) return
      for (const effect of effects) if (effect && typeof effect.cleanup === 'function') effect.cleanup()
      alive = false
      output = null
    },
  }
}

const labels = {
  'badge.auto': 'Auto',
  'badge.manual': 'Manual',
  'badge.unknown': 'Unknown',
  'badge.default': 'Default',
  'badge.subagent': 'Subagent',
  'badge.poisoned': 'Poisoned',
  'badge.poisonedUnsupported': 'Poisoned unsupported',
  'badge.unsupported': 'Unsupported',
  'badge.none': 'No effort-router decision',
}
const translations = (key) => labels[key] || key

function modern(t, hostOptions = {}) {
  setTestRuntimeVersion('0.2.2-alpha.2')
  const routes = []
  const services = hostOptions.services || new Map([['webServer', {
    register(route) { routes.push(route); return () => {} },
  }]])
  const host = createModernHost({
    apply: entry.apply,
    config: entry.Config({}),
    ...hostOptions,
    services,
  })
  t.after(() => host.dispose())
  return { host, route: routes.find((item) => item.path === '/effort-router/state') }
}

async function badgeBody(route, sessionId) {
  let body = ''
  await route.handler({ url: `/effort-router/state?view=badge&sessionId=${encodeURIComponent(sessionId)}` }, {
    writeHead() {},
    end(chunk) { body += chunk },
  })
  return JSON.parse(body)
}

test('NEXT badge route: a new session follows native logical Auto before its first decision', async (t) => {
  const { host, route } = modern(t, {
    nativeDefaults: { provider: 'gw', model: 'thinker', reasoningEffort: 'high' },
  })
  host.createAgent('next-badge-native-auto', {
    pending: { provider: 'gw', model: 'thinker', reasoningEffort: 'auto' },
  })
  const body = await badgeBody(route, 'next-badge-native-auto')
  assert.equal(body.last, null)
  assert.equal(body.selection?.mode, 'auto')
})

test('NEXT badge route: a new session exposes a concrete native default instead of assuming Auto', async (t) => {
  const { host, route } = modern(t, {
    nativeDefaults: { provider: 'gw', model: 'thinker', reasoningEffort: 'high' },
  })
  host.createAgent('next-badge-native-manual')
  const body = await badgeBody(route, 'next-badge-native-manual')
  assert.equal(body.last, null)
  assert.equal(body.selection?.mode, 'manual')
  assert.equal(body.selection?.effort, 'high')
})

test('NEXT green control: two modern decisions under raw native Auto never become manual', async (t) => {
  const { host, route } = modern(t)
  await host.primeCapability()
  const { agent } = host.createAgent('next-badge-two-auto', {
    effort: 'auto',
    pending: { provider: 'gw', model: 'thinker', reasoningEffort: 'auto' },
  })
  await host.announceAgent(agent)
  await host.runStep(agent, { claimed: [userMessage('第一次决策')] })
  assert.equal((await badgeBody(route, 'next-badge-two-auto')).last?.mode, 'auto')
  await host.runStep(agent, { claimed: [userMessage('第二次决策')] })
  assert.equal((await badgeBody(route, 'next-badge-two-auto')).last?.mode, 'auto')
  assert.equal(host.rawCurrent(agent).reasoningEffort, 'auto')
  assert.deepEqual(host.eventErrors, [])
})

test('NEXT Badge: without a decision, a concrete native selection is visible', async (t) => {
  const network = deferredFetch()
  const timers = fakeTimers()
  installGlobals(t, { fetch: network.fetch, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout })
  const runtime = createHookRuntime(Badge)
  t.after(() => runtime.unmount())
  runtime.render({ sessionId: 's-native-manual', t: translations })
  network.requests[0].respond({
    ok: true,
    enabled: true,
    showBadge: true,
    last: null,
    selection: { mode: 'manual', effort: 'high' },
  })
  await flushPromises()
  assert.equal(runtime.text(), 'Manual · high')
})

test('NEXT Badge: unknown native state stays neutral instead of fabricating Auto', async (t) => {
  const network = deferredFetch()
  const timers = fakeTimers()
  installGlobals(t, { fetch: network.fetch, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout })
  const runtime = createHookRuntime(Badge)
  t.after(() => runtime.unmount())
  runtime.render({ sessionId: 's-native-unknown', t: translations })
  network.requests[0].respond({
    ok: true,
    enabled: true,
    showBadge: true,
    last: null,
    selection: null,
  })
  await flushPromises()
  assert.equal(runtime.text(), 'Unknown')
})

test('NEXT Badge: an actual effort-router decision takes precedence over native selection', async (t) => {
  const network = deferredFetch()
  const timers = fakeTimers()
  installGlobals(t, { fetch: network.fetch, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout })
  const runtime = createHookRuntime(Badge)
  t.after(() => runtime.unmount())
  runtime.render({ sessionId: 's-actual-decision', t: translations })
  network.requests[0].respond({
    ok: true,
    enabled: true,
    showBadge: true,
    last: { mode: 'auto', effort: 'low', tier: 1 },
    selection: { mode: 'manual', effort: 'high' },
  })
  await flushPromises()
  assert.equal(runtime.text(), 'Auto · low')
})

test('NEXT badge equality: native selection changes are rendered even when last stays null', () => {
  const base = {
    sessionId: 's-selection-equality', ok: true, enabled: true, showBadge: true, last: null,
  }
  assert.equal(sameBadgeState(
    { ...base, selection: { mode: 'auto', effort: 'auto' } },
    { ...base, selection: { mode: 'manual', effort: 'high' } },
  ), false)
})

test('NEXT Badge: a public projection/event revision refreshes immediately and owns late responses', async (t) => {
  const network = deferredFetch()
  const timers = fakeTimers()
  installGlobals(t, { fetch: network.fetch, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout })
  const runtime = createHookRuntime(Badge)
  t.after(() => runtime.unmount())
  runtime.render({ sessionId: 's-revision', t: translations, revision: 0 })
  network.requests[0].respond({
    ok: true,
    enabled: true,
    showBadge: true,
    last: { mode: 'auto', effort: 'low', tier: 1 },
    selection: { mode: 'auto', effort: 'auto' },
  })
  await flushPromises()
  assert.equal(runtime.text(), 'Auto · low')

  runtime.render({ sessionId: 's-revision', t: translations, revision: 1 })
  assert.equal(network.requests.length, 2, 'revision change must not wait for the 2.5 s fallback timer')
  assert.equal(network.requests[0].signal.aborted, true, 'the obsolete read loses ownership immediately')
  network.requests[1].respond({
    ok: true,
    enabled: true,
    showBadge: true,
    last: { mode: 'manual', effort: 'high' },
    selection: { mode: 'manual', effort: 'high' },
  })
  await flushPromises()
  assert.equal(runtime.text(), 'Manual · high')
  assert.equal(timers.size(), 1, 'only the replacement read owns the fallback timer')
})

test('NEXT client entry: public projection/header streams drive revision and share slot lifetime', async (t) => {
  const network = deferredFetch()
  const timers = fakeTimers()
  const streams = publicSessionStreams()
  installGlobals(t, { fetch: network.fetch, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout })
  let registration
  const disposers = []
  const ctx = {
    locale: { bind: () => translations, register: () => {} },
    remote: { session: streams.session },
    slots: {
      inject(name, register) {
        if (name === 'conversation.input.right') register()
      },
      register(value, Component) {
        registration = { ...value, Component }
        return () => {}
      },
    },
    effect(create) {
      const dispose = create()
      if (typeof dispose === 'function') disposers.push(dispose)
    },
    inject() { throw new Error('chat captions must remain disabled in this fixture') },
  }
  clientApply(ctx)
  network.requests.find((request) => request.url.includes('view=config'))
    .respond({ ok: true, enabled: true, chatAnnotate: false })
  await flushPromises()
  assert.ok(registration, 'the real client entry registered its composer slot')
  const runtime = createHookRuntime(registration.Component)
  t.after(() => {
    runtime.unmount()
    streams.closeAll()
    for (const dispose of disposers.reverse()) dispose()
  })
  const badgeRequests = (sessionId) => network.requests.filter((request) => request.url.includes('view=badge')
    && request.url.includes('sessionId=' + encodeURIComponent(sessionId)))

  runtime.render(registration.inject('s-events-a'))
  assert.equal(streams.active('s-events-a').length, 2,
    'one observeProjections and one observeEvent subscription belong to the mounted session')
  assert.deepEqual(badgeRequests('s-events-a').length, 1)
  badgeRequests('s-events-a')[0].respond({
    ok: true, enabled: true, showBadge: true,
    last: null, selection: { mode: 'auto', effort: 'auto' },
  })
  await flushPromises()
  assert.equal(runtime.text(), 'Auto')

  streams.emit('projections', {
    type: 'projection', sessionId: 's-events-a', seq: 1,
    changes: [{ key: 'modelSelection', val: { next: null, lastUsed: null } }],
  })
  await flushPromises()
  assert.equal(badgeRequests('s-events-a').length, 2,
    'a native projection change invalidates the badge without waiting for the poll')
  badgeRequests('s-events-a')[1].respond({
    ok: true, enabled: true, showBadge: true,
    last: null, selection: { mode: 'manual', effort: 'high' },
  })
  await flushPromises()
  assert.equal(runtime.text(), 'Manual · high')

  streams.emit('event', {
    type: 'event',
    event: { type: 'step/start', seq: 2, data: {} },
  })
  await flushPromises()
  assert.equal(badgeRequests('s-events-a').length, 2, 'unrelated durable events do not cause reads')
  streams.emit('event', {
    type: 'event',
    event: { type: 'request/header', seq: 3, data: { header: {} } },
  })
  await flushPromises()
  assert.equal(badgeRequests('s-events-a').length, 3,
    'request/header refreshes the already-recorded effort-router decision')
  badgeRequests('s-events-a')[2].respond({
    ok: true, enabled: true, showBadge: true,
    last: { mode: 'auto', effort: 'low' }, selection: { mode: 'auto', effort: 'auto' },
  })
  await flushPromises()
  assert.equal(runtime.text(), 'Auto · low')

  const oldSubscriptions = streams.active('s-events-a')
  runtime.render(registration.inject('s-events-b'))
  assert.ok(oldSubscriptions.every((subscription) => subscription.signal?.aborted),
    'session switch aborts both old public streams')
  assert.equal(streams.active('s-events-a').length, 0)
  assert.equal(streams.active('s-events-b').length, 2)
  assert.equal(badgeRequests('s-events-b').length, 1)
  badgeRequests('s-events-b')[0].respond({
    ok: true, enabled: true, showBadge: true,
    last: null, selection: { mode: 'auto', effort: 'auto' },
  })
  await flushPromises()

  const currentSubscriptions = streams.active('s-events-b')
  runtime.unmount()
  assert.ok(currentSubscriptions.every((subscription) => subscription.signal?.aborted),
    'unmount aborts both public streams')
  assert.equal(streams.active().length, 0)
})
