import test, { before } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { build } from 'esbuild'

// Next-phase behavioral contract. These tests execute the real client modules
// after an in-memory esbuild bundle; they never write lib/client.js.
const ROOT = fileURLToPath(new URL('../', import.meta.url))
const ROW_SELECTOR = 'tr[data-trajectory-row-key]'
const SESSION_A = 'session-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
const SESSION_B = 'session-bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'
const SESSION_C = 'session-cccccccc-cccc-cccc-cccc-cccccccccccc'
const SESSION_D = 'session-dddddddd-dddd-dddd-dddd-dddddddddddd'
const ANCHOR_ID = 'assistant\0' + '1' + '\0' + '1'

let Badge
let startTrajectoryDecorator

const reactRuntimePlugin = {
  name: 'minimal-react-runtime',
  setup(builder) {
    builder.onResolve({ filter: /^react$/ }, () => ({ path: 'react', namespace: 'test-react' }))
    builder.onResolve({ filter: /^react\/jsx-runtime$/ }, () => ({ path: 'jsx', namespace: 'test-react' }))
    builder.onLoad({ filter: /.*/, namespace: 'test-react' }, (args) => ({
      loader: 'js',
      contents: args.path === 'react'
        ? `const runtime = () => globalThis.__effortRouterNextReact
           export function useState(...args) { return runtime().useState(...args) }
           export function useEffect(...args) { return runtime().useEffect(...args) }`
        : `export const Fragment = Symbol('Fragment')
           export function jsx(type, props) { return { type, props } }
           export const jsxs = jsx`,
    }))
  },
}

async function importBundle(entry, plugins = []) {
  const result = await build({
    entryPoints: [join(ROOT, 'src/client', entry)],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'neutral',
    target: 'node22',
    jsx: 'automatic',
    plugins,
    logLevel: 'silent',
  })
  const source = result.outputFiles[0].text
  return import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'))
}

before(async () => {
  ;({ Badge } = await importBundle('Badge.tsx', [reactRuntimePlugin]))
  ;({ startTrajectoryDecorator } = await importBundle('trajectory.ts'))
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
      options,
      signal: options.signal,
      resolve,
      reject,
      respond(payload) {
        resolve({ ok: true, json: async () => payload })
      },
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
    delays() { return [...timers.values()].map((timer) => timer.delay) },
  }
}

function fakeFrames() {
  let nextId = 1
  const frames = new Map()
  return {
    requestAnimationFrame(callback) {
      const id = nextId++
      frames.set(id, callback)
      return id
    },
    cancelAnimationFrame(id) { frames.delete(id) },
    flush() {
      const pending = [...frames.values()]
      frames.clear()
      for (const callback of pending) callback()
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

// Small hook runtime for the real Badge component, including effect cleanup.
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
    globalThis.__effortRouterNextReact = runtime
    try { output = Component(props) } finally {
      rendering = false
      delete globalThis.__effortRouterNextReact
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

class FakeElement {
  constructor(tagName) {
    this.tagName = tagName.toUpperCase()
    this.nodeType = 1
    this.attributes = new Map()
    this.children = []
    this.parentElement = null
    this.listeners = new Map()
    this.textContent = ''
    this.clickCount = 0
    const styleValues = new Map()
    this.style = {
      getPropertyValue: (name) => styleValues.get(name) || '',
      setProperty: (name, value) => styleValues.set(name, String(value)),
    }
  }

  get isConnected() {
    return this.parentElement ? this.parentElement.isConnected : this.tagName === 'BODY'
  }

  get firstElementChild() { return this.children[0] || null }

  setAttribute(name, value) { this.attributes.set(name, String(value)) }
  getAttribute(name) { return this.attributes.has(name) ? this.attributes.get(name) : null }
  removeAttribute(name) { this.attributes.delete(name) }

  matches(selector) {
    if (selector === ROW_SELECTOR) {
      return this.tagName === 'TR' && this.attributes.has('data-trajectory-row-key')
    }
    if (selector === '[data-conversation-session]') return this.attributes.has('data-conversation-session')
    if (selector === 'button[data-request-run-index]') {
      return this.tagName === 'BUTTON' && this.attributes.has('data-request-run-index')
    }
    return false
  }

  closest(selector) {
    for (let node = this; node; node = node.parentElement) if (node.matches(selector)) return node
    return null
  }

  descendants() { return this.children.flatMap((child) => [child, ...child.descendants()]) }

  querySelector(selector) {
    if (selector === 'td:first-child') return this.children.find((child) => child.tagName === 'TD') || null
    if (selector === 'td:last-child') return [...this.children].reverse().find((child) => child.tagName === 'TD') || null
    return this.descendants().find((node) => node.matches(selector)) || null
  }

  querySelectorAll(selector) { return this.descendants().filter((node) => node.matches(selector)) }

  appendChild(child) {
    if (child.parentElement) child.remove()
    child.parentElement = this
    this.children.push(child)
    return child
  }

  insertAdjacentElement(position, child) {
    assert.equal(position, 'afterbegin')
    if (child.parentElement) child.remove()
    child.parentElement = this
    this.children.unshift(child)
    return child
  }

  addEventListener(type, listener) {
    const current = this.listeners.get(type) || new Set()
    current.add(listener)
    this.listeners.set(type, current)
  }

  dispatchEvent(event) {
    for (const listener of this.listeners.get(event.type) || []) listener(event)
  }

  click() {
    this.clickCount += 1
    this.dispatchEvent({ type: 'click', stopPropagation() {}, preventDefault() {} })
  }

  remove() {
    if (!this.parentElement) return
    const siblings = this.parentElement.children
    const index = siblings.indexOf(this)
    if (index >= 0) siblings.splice(index, 1)
    this.parentElement = null
  }
}

function addRow(root, step = 1) {
  const row = new FakeElement('tr')
  row.setAttribute('data-kind', 'message')
  row.setAttribute('data-trajectory-row-key', encodeURIComponent(ANCHOR_ID.replace(/1$/, String(step))))
  const eventCell = new FakeElement('td')
  const contentCell = new FakeElement('td')
  const dot = new FakeElement('button')
  dot.setAttribute('data-request-run-index', String(step - 1))
  dot.setAttribute('data-label', 'Request #' + step)
  eventCell.appendChild(dot)
  contentCell.appendChild(new FakeElement('span'))
  row.appendChild(eventCell)
  row.appendChild(contentCell)
  root.appendChild(row)
  return row
}

function addRoot(body, sessionId, onRowScan) {
  const root = new FakeElement('div')
  root.setAttribute('data-conversation-session', sessionId)
  const querySelectorAll = root.querySelectorAll.bind(root)
  root.querySelectorAll = (selector) => {
    if (selector === ROW_SELECTOR) onRowScan()
    return querySelectorAll(selector)
  }
  addRow(root)
  body.appendChild(root)
  return { root }
}

function trajectoryWorld() {
  const body = new FakeElement('body')
  const listeners = new Map()
  const document = {
    body,
    visibilityState: 'visible',
    createElement: (tag) => new FakeElement(tag),
    querySelectorAll: (selector) => body.querySelectorAll(selector),
    addEventListener(type, listener) {
      const current = listeners.get(type) || new Set()
      current.add(listener)
      listeners.set(type, current)
    },
    removeEventListener(type, listener) { listeners.get(type)?.delete(listener) },
    dispatchEvent(event) {
      for (const listener of listeners.get(event.type) || []) listener(event)
    },
  }
  const world = {
    document,
    body,
    rowScans: 0,
    addRoot(id) {
      return addRoot(body, id, () => { world.rowScans += 1 })
    },
  }
  world.first = world.addRoot(SESSION_A)
  return world
}

function anchorsPayload(effort = 'high') {
  return {
    ok: true,
    trajectoryAnnotate: true,
    anchors: { [ANCHOR_ID]: { provider: 'provider', model: 'model', effort } },
  }
}

function setupTrajectory(t, options = {}) {
  const world = trajectoryWorld()
  const { fetch, requests } = deferredFetch()
  const timers = fakeTimers()
  const frames = fakeFrames()
  const observers = []
  class TestMutationObserver {
    constructor(callback) {
      this.callback = callback
      observers.push(this)
    }
    observe(target, options) {
      this.target = target
      this.options = options
    }
    disconnect() { this.disconnected = true }
  }
  const mutate = (records) => {
    for (const observer of observers) {
      const owned = records.filter((record) => {
        if (observer.target === record.target) return true
        if (!observer.options || !observer.options.subtree) return false
        for (let node = record.target; node; node = node.parentElement) {
          if (node === observer.target) return true
        }
        return false
      })
      if (owned.length > 0) observer.callback(owned)
    }
  }
  installGlobals(t, {
    document: world.document,
    localStorage: { getItem: () => null },
    fetch,
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    requestAnimationFrame: frames.requestAnimationFrame,
    cancelAnimationFrame: frames.cancelAnimationFrame,
    MutationObserver: TestMutationObserver,
    ...(options.withoutAbortController ? { AbortController: undefined } : {}),
  })
  return Object.assign(world, { requests, timers, frames, observers, mutate })
}

function childMutation(target, added) {
  return { type: 'childList', target, addedNodes: added, removedNodes: [] }
}

function sessionMutation(target) {
  return {
    type: 'attributes', target, attributeName: 'data-conversation-session',
    addedNodes: [], removedNodes: [],
  }
}

test('next: hidden root/row/session mutations sleep and visible resumes each root once', { concurrency: false }, async (t) => {
  const world = setupTrajectory(t)
  const second = world.addRoot(SESSION_B)
  world.mutate([childMutation(world.body, [second.root])])
  const stop = startTrajectoryDecorator()
  t.after(stop)
  assert.equal(world.requests.length, 2)
  for (const request of world.requests) request.respond(anchorsPayload())
  await flushPromises()
  world.frames.flush()

  world.document.visibilityState = 'hidden'
  world.document.dispatchEvent({ type: 'visibilitychange' })
  world.rowScans = 0

  const addedRow = addRow(world.first.root, 2)
  world.mutate([childMutation(world.first.root, [addedRow])])
  world.first.root.setAttribute('data-conversation-session', SESSION_C)
  world.mutate([sessionMutation(world.first.root)])
  const third = world.addRoot(SESSION_D)
  world.mutate([childMutation(world.body, [third.root])])

  const hidden = {
    scans: world.rowScans,
    requests: world.requests.length - 2,
    timers: world.timers.size(),
  }
  world.document.visibilityState = 'visible'
  world.document.dispatchEvent({ type: 'visibilitychange' })
  const resumed = world.requests.length - 2
  for (const request of world.requests.slice(2)) request.respond(anchorsPayload())
  await flushPromises()
  world.frames.flush()

  assert.deepEqual(
    { hidden, resumed },
    { hidden: { scans: 0, requests: 0, timers: 0 }, resumed: 3 },
    'hidden mutations must only dirty roots; one visible event coalesces one resume per live root',
  )
})

test('next: streamed rows use trailing 2.5s polling without repeated full-row scans', { concurrency: false }, async (t) => {
  const world = setupTrajectory(t)
  const stop = startTrajectoryDecorator()
  t.after(stop)
  world.requests[0].respond(anchorsPayload())
  await flushPromises()
  world.frames.flush()
  assert.deepEqual(world.timers.delays(), [2500])
  world.rowScans = 0

  const addedRow = addRow(world.first.root, 2)
  world.mutate([childMutation(world.first.root, [addedRow])])
  const beforeTrailing = {
    requests: world.requests.length,
    scans: world.rowScans,
    timers: world.timers.delays(),
  }
  const ranTrailingTimer = world.timers.runNext()
  const afterTrailing = {
    requests: world.requests.length,
    scans: world.rowScans,
  }

  assert.deepEqual(
    { beforeTrailing, ranTrailingTimer, afterTrailing },
    {
      beforeTrailing: { requests: 1, scans: 0, timers: [2500] },
      ranTrailingTimer: true,
      afterTrailing: { requests: 2, scans: 1 },
    },
    'new rows mark dirtiness; the existing trailing timer performs one scan and one request',
  )
})

test('next: without AbortController an old finally cannot release the new single-flight', { concurrency: false }, async (t) => {
  const world = setupTrajectory(t, { withoutAbortController: true })
  const stop = startTrajectoryDecorator()
  t.after(stop)
  assert.equal(world.requests.length, 1)

  world.first.root.setAttribute('data-conversation-session', SESSION_B)
  world.mutate([sessionMutation(world.first.root)])
  assert.equal(world.requests.length, 2)
  world.requests[0].respond(anchorsPayload('old'))
  await flushPromises()
  const timersAfterOldFinally = world.timers.size()
  const ranExtraTimer = world.timers.runNext()

  assert.deepEqual(
    {
      timersAfterOldFinally,
      ranExtraTimer,
      requests: world.requests.length,
    },
    {
      timersAfterOldFinally: 0,
      ranExtraTimer: false,
      requests: 2,
    },
    'request ownership must use a generation/token, not null controller equality',
  )
})

test('next: Badge sleeps without hidden timers and refreshes immediately when visible', { concurrency: false }, async (t) => {
  const { fetch, requests } = deferredFetch()
  const timers = fakeTimers()
  const listeners = new Map()
  const document = {
    visibilityState: 'visible',
    addEventListener(type, listener) {
      const current = listeners.get(type) || new Set()
      current.add(listener)
      listeners.set(type, current)
    },
    removeEventListener(type, listener) { listeners.get(type)?.delete(listener) },
    dispatchEvent(event) {
      for (const listener of listeners.get(event.type) || []) listener(event)
    },
  }
  installGlobals(t, {
    document,
    fetch,
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
  })
  const runtime = createHookRuntime(Badge)
  t.after(() => runtime.unmount())
  runtime.render({ sessionId: SESSION_A, t: (key) => key })
  requests[0].respond({
    ok: true, enabled: true, showBadge: true,
    last: { mode: 'auto', effort: 'high' },
  })
  await flushPromises()
  assert.deepEqual(timers.delays(), [2500])

  document.visibilityState = 'hidden'
  document.dispatchEvent({ type: 'visibilitychange' })
  const timersOnHide = timers.size()
  const ranHiddenTimer = timers.runNext()
  const timersAfterHiddenTick = timers.size()
  document.visibilityState = 'visible'
  document.dispatchEvent({ type: 'visibilitychange' })

  assert.deepEqual(
    {
      timersOnHide,
      ranHiddenTimer,
      timersAfterHiddenTick,
      requestsAfterResume: requests.length,
    },
    {
      timersOnHide: 0,
      ranHiddenTimer: false,
      timersAfterHiddenTick: 0,
      requestsAfterResume: 2,
    },
    'visibility events own sleep/wake; no 10-second empty wake loop remains',
  )
})
