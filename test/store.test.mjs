/**
 * store.js unit tests — store path resolution (the cross-profile race fix)
 * and a flush roundtrip.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, existsSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createStore, resolveStoreFile } from '../lib/store.js'

test('resolveStoreFile: an explicit profileContext dir wins over every env', () => {
  const file = resolveStoreFile({ DSH_HOME: '/h', DSH_PROFILE: 'web', DSH_PROFILE_DIR: '/h/profiles/web' }, '/h/profiles/desktop')
  assert.equal(file, join('/h/profiles/desktop', '.effort-router', 'state.json'))
})

test('resolveStoreFile: DSH_PROFILE_DIR is the env fallback', () => {
  const file = resolveStoreFile({ DSH_PROFILE_DIR: '/h/profiles/desktop', DSH_HOME: '/h' })
  assert.equal(file, join('/h/profiles/desktop', '.effort-router', 'state.json'))
})

test('resolveStoreFile: DSH_PROFILE name, then the web default', () => {
  assert.equal(
    resolveStoreFile({ DSH_HOME: '/h', DSH_PROFILE: 'desktop' }),
    join('/h', 'profiles', 'desktop', '.effort-router', 'state.json'),
  )
  assert.equal(
    resolveStoreFile({ DSH_HOME: '/h' }),
    join('/h', 'profiles', 'web', '.effort-router', 'state.json'),
  )
})

test('createStore: record flushes to disk and reloads', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'er-store-'))
  const file = join(dir, 'state.json')
  const store = createStore(file, { info() {}, warn() {} })
  store.record('s1', { at: 1, turn: 1, step: 1, mode: 'auto', effort: 'high' })
  store.flush()
  assert.ok(existsSync(file))
  const reopened = createStore(file, { info() {}, warn() {} })
  assert.equal(reopened.last('s1').effort, 'high')
  assert.equal(reopened.recent('s1').length, 1)
  // corrupt files degrade to empty, never throw
  const corrupt = join(dir, 'corrupt.json')
  const bad = createStore(corrupt, { info() {}, warn() {} })
  assert.equal(bad.last('nope'), undefined)
})

test('createStore: compact JSON and dispose flush the last decision exactly once', () => {
  const dir = mkdtempSync(join(tmpdir(), 'er-store-dispose-'))
  const file = join(dir, 'state.json')
  const store = createStore(file, { info() {}, warn() {} })
  store.record('s1', { at: 1, turn: 1, step: 1, mode: 'auto', effort: 'low' })
  store.dispose()
  const text = readFileSync(file, 'utf8')
  assert.equal(text.includes('\n  "'), false, 'the store is compact JSON, not pretty-printed')
  const reopened = createStore(file, { info() {}, warn() {} })
  assert.equal(reopened.last('s1').effort, 'low', 'dispose performs the final durable write')
  store.dispose()
  assert.equal(store.last('s1').effort, 'low', 'a repeated dispose is safe')
})

test('createStore: the 200-session bound evicts the least recently written session, not FIFO', () => {
  const dir = mkdtempSync(join(tmpdir(), 'er-store-lru-'))
  const store = createStore(join(dir, 'state.json'), { info() {}, warn() {} })
  const row = (at) => ({ at, turn: 1, step: 1, mode: 'auto', effort: 'low' })
  store.record('s0', row(0))
  store.record('s1', row(1))
  for (let i = 2; i < 200; i += 1) store.record('s' + i, row(i))

  store.record('s0', row(200))
  store.record('overflow', row(201))

  assert.equal(store.last('s0').at, 200, 'the freshly rewritten oldest key is refreshed')
  assert.equal(store.last('s1'), undefined, 'the least recently written key is the one evicted')
  assert.equal(store.last('overflow').at, 201)
  store.flush()
  const reopened = createStore(join(dir, 'state.json'), { info() {}, warn() {} })
  assert.equal(reopened.last('s0').at, 200)
  assert.equal(reopened.last('s1'), undefined)
})

test('createStore: an unwritable path warns ONCE and keeps serving in memory', () => {
  // A plain FILE where the store needs a directory: mkdirSync fails with
  // ENOTDIR, which is the "profile dir is not writable" class of failure.
  const dir = mkdtempSync(join(tmpdir(), 'er-store-blocked-'))
  const blocker = join(dir, 'blocker')
  writeFileSync(blocker, 'not a directory')
  const warns = []
  const store = createStore(join(blocker, 'state.json'), { info() {}, warn: (m) => warns.push(m) })
  store.record('s1', { at: 1, turn: 1, step: 1, mode: 'auto', effort: 'low' })
  store.flush()
  // The READ path warning is platform-specific: reading `<regular file>/state.json`
  // raises ENOTDIR on POSIX (warned once as "could not be read … starting empty")
  // but ENOENT on Windows (silently an empty store). Only the WRITE warning is
  // this test's contract, so count that one and let the platforms differ above.
  const unwritable = () => warns.filter((line) => /decision store is not writable/.test(line))
  assert.equal(unwritable().length, 1, 'a permanently unwritable store must be visible')
  assert.match(unwritable()[0], /decision store is not writable/)
  // In-memory state still answers, and the warning is not repeated every flush.
  assert.equal(store.last('s1').effort, 'low')
  store.record('s1', { at: 2, turn: 1, step: 2, mode: 'auto', effort: 'high' })
  store.flush()
  assert.equal(unwritable().length, 1, 'the warning fires once per run, not per write')
  assert.equal(store.last('s1').effort, 'high')
})
