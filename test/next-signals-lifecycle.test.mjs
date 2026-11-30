import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createSignals } from '../lib/signals.js'
import { normalizePolicyConfig, tokenEstimate } from '../lib/policy.js'

const silentLogger = { info() {}, warn() {} }

function makeAgent(messages, id) {
  return {
    sessionId: id,
    session: {
      id,
      header: {},
      surface: { replaceGeneration: 7 },
      deriveMessages: () => messages,
    },
  }
}

function makeSignals(config = {}) {
  const configOf = typeof config === 'function' ? config : () => config
  return createSignals({
    config: () => normalizePolicyConfig(configOf()),
    logger: silentLogger,
  })
}

function userMsg(text) {
  return { role: 'user', content: [{ type: 'text', text }] }
}

function assistantBatch(calls) {
  return {
    role: 'assistant',
    content: [
      { type: 'reasoning', text: 'thinking' },
      ...calls.map(({ callId, name, args = '{}' }) => ({
        type: 'tool-call', callId, name, arguments: args,
      })),
    ],
  }
}

function toolResult(callId, text, isError = false) {
  return {
    role: 'tool',
    toolCallId: callId,
    isError,
    source: { kind: 'tool', callId },
    content: [{ type: 'text', text }],
  }
}

test('FR-014: a disabled foreground subagent result is not replayed on re-enable', () => {
  const messages = [userMsg('inspect the repository')]
  const agent = makeAgent(messages, 'subagent-blind-off-foreground')
  let subagentReturnBump = false
  const signals = makeSignals(() => ({ subagentReturnBump }))

  signals.collect(agent, { turn: 1, step: 1 })
  messages.push(
    assistantBatch([{ callId: 'sub-off', name: 'subagent', args: '{"prompt":"inspect"}' }]),
    toolResult('sub-off', 'finished while disabled'),
  )
  const disabled = signals.collect(agent, { turn: 1, step: 2 })

  subagentReturnBump = true
  const reenabled = signals.collect(agent, { turn: 1, step: 3 })

  assert.deepEqual(
    { disabled: disabled.subagentReturn, reenabled: reenabled.subagentReturn },
    { disabled: 0, reenabled: 0 },
    're-enabling without a new result must start from an empty subagent-return window',
  )
})

test('FR-012/FR-014: a parallel sibling result is not a subagent return', () => {
  const messages = [userMsg('inspect and delegate')]
  const agent = makeAgent(messages, 'subagent-parallel-call-ownership')
  const signals = makeSignals()

  signals.collect(agent, { turn: 1, step: 1 })
  messages.push(
    assistantBatch([
      { callId: 'sub-1', name: 'subagent', args: '{"prompt":"inspect"}' },
      { callId: 'read-1', name: 'read', args: '{"path":"README.md"}' },
    ]),
    toolResult('read-1', 'ordinary sibling result'),
  )
  const siblingOnly = signals.collect(agent, { turn: 1, step: 2 })

  messages.push(toolResult('sub-1', 'actual subagent result'))
  const actualReturn = signals.collect(agent, { turn: 1, step: 3 })

  assert.deepEqual(
    { siblingOnly: siblingOnly.subagentReturn, actualReturn: actualReturn.subagentReturn },
    { siblingOnly: 0, actualReturn: 1 },
    'only the result whose callId belongs to the subagent call may raise the signal',
  )
})

test('FR-044/NFR-004: same-generation shrink consumes an appended genuine suffix once', () => {
  const newBrief = 'refactor the module and add tests'
  const messages = [
    userMsg('today weather'),
    assistantBatch([{ callId: 'old-call', name: 'read', args: '{"path":"old"}' }]),
    toolResult('old-call', 'old successful result'),
    { role: 'assistant', content: [{ type: 'text', text: 'old work' }] },
    { role: 'assistant', content: [{ type: 'text', text: 'old tail' }] },
  ]
  const agent = makeAgent(messages, 'projection-shrink-with-new-suffix')
  const signals = makeSignals()
  const before = signals.collect(agent, { turn: 1, step: 1 })

  const compactedWithNewSuffix = [
    { role: 'assistant', content: [{ type: 'text', text: 'summary' }] },
    userMsg(newBrief),
    assistantBatch([{ callId: 'new-call', name: 'read', args: '{"path":"new"}' }]),
    toolResult('new-call', '[exit code: 7] new failure', true),
  ]
  assert.ok(compactedWithNewSuffix.length < messages.length, 'the fixture must exercise shrink, not append-only growth')
  agent.session.deriveMessages = () => compactedWithNewSuffix

  const after = signals.collect(agent, { turn: 2, step: 1 })
  assert.deepEqual(
    {
      origin: after.originClass,
      briefRaw: after.briefVolumeRaw,
      errors: after.taskErrors,
      toolCalls: after.toolCalls,
    },
    {
      origin: 'engineering',
      briefRaw: before.briefVolumeRaw + tokenEstimate(newBrief),
      errors: 1,
      toolCalls: before.toolCalls + 1,
    },
    'the new suffix must be consumed without replaying the old brief or tool call',
  )

  const settled = signals.collect(agent, { turn: 2, step: 2 })
  assert.deepEqual(
    {
      origin: settled.originClass,
      briefRaw: settled.briefVolumeRaw,
      errors: settled.taskErrors,
      toolCalls: settled.toolCalls,
    },
    {
      origin: after.originClass,
      briefRaw: after.briefVolumeRaw,
      errors: after.taskErrors,
      toolCalls: after.toolCalls,
    },
    'an unchanged projection must not consume the replacement suffix twice',
  )
})

function numericMapSizes(maps) {
  return maps
    .filter((map) => map.size > 0 && [...map.keys()].every((key) => typeof key === 'number'))
    .map((map) => map.size)
    .sort((a, b) => a - b)
}

test('NFR-004: projection-only occurrence ledgers prune and a late claim stays an echo', () => {
  const messages = []
  const agent = makeAgent(messages, 'projection-only-ledger-retention')
  const signals = makeSignals()
  const trackedMaps = []
  const originalSet = Map.prototype.set
  let beforeLateClaim
  let afterLateClaim
  let sizesBeforeLateClaim
  let sizesAfterLateClaim

  Map.prototype.set = function (key, value) {
    if (!trackedMaps.includes(this)) trackedMaps.push(this)
    return originalSet.call(this, key, value)
  }

  try {
    for (let turn = 1; turn <= 20; turn += 1) {
      messages.push(userMsg(`unique projection brief ${turn}`))
      beforeLateClaim = signals.collect(agent, { turn, step: 1 })
    }
    sizesBeforeLateClaim = numericMapSizes(trackedMaps)

    signals.onClaimed({ agent, message: messages[messages.length - 1], turn: 20 })
    afterLateClaim = signals.collect(agent, { turn: 20, step: 2 })
    sizesAfterLateClaim = numericMapSizes(trackedMaps)
  } finally {
    Map.prototype.set = originalSet
  }

  assert.equal(
    afterLateClaim.briefVolumeRaw,
    beforeLateClaim.briefVolumeRaw,
    'a late claim for the current projected brief must not open a second task',
  )
  assert.deepEqual(
    sizesBeforeLateClaim,
    [5, 5],
    'claimed and projectionLedger must both retain only turns 16 through 20',
  )
  assert.deepEqual(
    sizesAfterLateClaim,
    [1, 5, 5],
    'the late claim adds one current claimLedger entry without reviving pruned occurrences',
  )
})
