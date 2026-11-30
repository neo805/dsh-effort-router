import './test-profile.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createQualityStore } from '../lib/quality-store.js'
import { sanitizeQualityRecord } from '../lib/quality.js'
import {
  ENGINEERING,
  createModernHost,
  loadApplyForRuntime,
  setTestRuntimeVersion,
  userMessage,
} from './helpers/host-0.2.2-harness.mjs'

const entry = await loadApplyForRuntime('0.2.2-rc.3')
let hostSequence = 0
const ARMS = JSON.stringify([
  { id: 'baseline', weight: 1 },
  { id: 'candidate', weight: 0, toolRamp: [1] },
])

function noTool(text = 'no tool call') {
  return { role: 'assistant', content: [{ type: 'text', text }] }
}

function recordFixture(overrides = {}) {
  return {
    id: 'seeded-assignment',
    at: Date.now() - 2 * 24 * 60 * 60 * 1000,
    contract: 'QualityContract-v1',
    experimentId: 'next-quality-store',
    parentHash: 'a'.repeat(64),
    sessionHash: 'b'.repeat(64),
    modelHash: 'c'.repeat(64),
    arm: 'baseline',
    origin: 'parent',
    subagent: false,
    budgetBand: 'below',
    actualEffort: 'high',
    actualRank: 3,
    decisionStep: 1,
    decisionEventSeq: 1,
    status: 'censored',
    toolCalls: 0,
    toolErrors: 0,
    severeFailures: 0,
    hardViolations: 0,
    ...overrides,
  }
}

function writeQualityFile(file, records) {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify({
    version: 1,
    contract: 'QualityContract-v1',
    records,
  }), 'utf8')
}

function readQualityFile(file) {
  return JSON.parse(readFileSync(file, 'utf8'))
}

async function modernHostWithFile(t, {
  mode = 'observe',
  limit = 1,
  retentionDays = 1,
  seed,
} = {}) {
  setTestRuntimeVersion('0.2.2-rc.3')
  const dir = mkdtempSync(join(tmpdir(), 'er-next-quality-store-'))
  const file = join(dir, '.effort-router', 'quality.json')
  if (seed) writeQualityFile(file, seed)
  const routes = []
  const services = new Map([
    ['profileContext', { name: 'next-quality-store', dir }],
    ['webServer', { register(route) { routes.push(route); return () => {} } }],
  ])
  const host = createModernHost({
    apply: entry.apply,
    services,
    config: entry.Config({
      qualityMode: mode,
      qualityExperimentId: 'next-quality-store',
      qualityArms: ARMS,
      qualityRecordLimit: limit,
      qualityRetentionDays: retentionDays,
    }),
  })
  t.after(() => host.dispose())
  await host.primeCapability()
  const id = `next-quality-store-${++hostSequence}`
  const { agent } = host.createAgent(id, {
    effort: 'auto',
    pending: { provider: 'gw', model: 'thinker', reasoningEffort: 'auto' },
  })
  await host.announceAgent(agent)
  return { file, host, agent }
}

test('QualityContract-v1 host store: qualityRecordLimit bounds persisted records, not only the route', async (t) => {
  const { file, host, agent } = await modernHostWithFile(t, { limit: 1 })
  await host.runContinuousTurn(agent, {
    turn: 1,
    steps: [
      { assistantMessage: noTool() },
      { assistantMessage: noTool() },
    ],
  })
  const persisted = readQualityFile(file).records
  assert.equal(persisted.length, 1, 'the durable store must enforce the configured limit')
  assert.equal(persisted[0].decisionStep, 2, 'bounded retention keeps the newest assignment')
})

test('QualityContract-v1 host store: qualityRetentionDays evicts expired persisted records', async (t) => {
  const expired = recordFixture()
  const { file, host, agent } = await modernHostWithFile(t, {
    retentionDays: 1,
    seed: [expired],
  })
  await host.runContinuousTurn(agent, {
    turn: 1,
    steps: [{ assistantMessage: noTool() }],
  })
  const persisted = readQualityFile(file).records
  assert.equal(persisted.some((row) => row.id === expired.id), false,
    'the configured one-day TTL must remove the two-day-old record')
})

test('QualityContract-v1 off mode: turn/end never rewrites or prunes a pre-existing quality file', async (t) => {
  const expired = recordFixture({ at: Date.now() - 400 * 24 * 60 * 60 * 1000 })
  const { file, host, agent } = await modernHostWithFile(t, {
    mode: 'off',
    seed: [expired],
  })
  const before = readFileSync(file, 'utf8')
  await host.runContinuousTurn(agent, {
    turn: 1,
    steps: [{ assistantMessage: noTool() }],
  })
  assert.equal(readFileSync(file, 'utf8'), before,
    'off must be side-effect free, including retention pruning during turn/end flush')
})

test('QualityContract-v1 store: finalization upserts one assignment id instead of appending a duplicate', () => {
  const dir = mkdtempSync(join(tmpdir(), 'er-next-quality-upsert-'))
  const file = join(dir, 'quality.json')
  const store = createQualityStore({ file, limit: 10, retentionDays: 30 })
  assert.equal(typeof store.upsert, 'function',
    'deferred H-window finalization needs an id-keyed upsert operation')
  const opened = sanitizeQualityRecord(recordFixture({ at: Date.now() }))
  store.upsert(opened)
  store.upsert(sanitizeQualityRecord({
    ...opened,
    status: 'error',
    toolCalls: 1,
    toolErrors: 1,
  }))
  store.flush()
  const persisted = readQualityFile(file).records
  assert.equal(persisted.length, 1)
  assert.equal(persisted[0].id, opened.id)
  assert.equal(persisted[0].status, 'error')
  assert.equal(persisted[0].toolErrors, 1)
  store.dispose()
})

test('QualityContract-v1 store: a failed temp write preserves the previous durable file', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'er-next-quality-atomic-'))
  const file = join(dir, 'quality.json')
  writeQualityFile(file, [recordFixture({ at: Date.now() })])
  const before = readFileSync(file, 'utf8')
  // Match lib/store.js's file.tmp contract: a directory at the temp path makes
  // the write fail before rename, without mocking node:fs or the implementation.
  mkdirSync(file + '.tmp')
  const warnings = []
  const store = createQualityStore(file, {
    limit: 10,
    retentionDays: 30,
    warn: (message) => warnings.push(message),
  })
  t.after(() => store.dispose())
  store.record(recordFixture({ id: 'replacement', at: Date.now() }))
  store.flush()
  assert.equal(readFileSync(file, 'utf8'), before,
    'directly overwriting quality.json would destroy the last valid snapshot on a failed write')
  assert.equal(warnings.length, 1, 'the persistence failure remains visible')
})
