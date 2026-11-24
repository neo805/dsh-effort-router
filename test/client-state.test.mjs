/**
 * Client polling/identity contracts that do not need a browser DOM:
 * response generations and badge ownership.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createPollGuard } from '../src/client/poll-guard.js'
import { badgeEffortText, badgeForSession, sameBadgeState } from '../src/client/badge-state.js'

test('poll guard: a response captured before a session switch is stale', () => {
  const guard = createPollGuard()
  assert.equal(guard.updateSession(null), false, 'initial identity is already current')
  const initial = guard.snapshot()

  assert.equal(guard.updateSession('session-a'), true)
  assert.equal(guard.isCurrent(initial), false, 'the empty-session response is stale')

  const a = guard.snapshot()
  assert.equal(guard.isCurrent(a), true)
  assert.equal(guard.updateSession('session-a'), false, 'same session keeps the generation')
  assert.equal(guard.isCurrent(a), true)

  assert.equal(guard.updateSession('session-b'), true)
  assert.equal(guard.isCurrent(a), false, 'A must never paint B after the switch')
  const b = guard.snapshot()
  assert.equal(b.sessionId, 'session-b')
  assert.equal(Object.hasOwn(b, 'hint'), false, 'the merged tool-call hint channel is gone')
  assert.equal(guard.isCurrent(b), true)
})

test('badge state is only rendered for the session it was fetched for', () => {
  const state = { sessionId: 'session-a', ok: true, enabled: true, last: { effort: 'high' } }
  assert.equal(badgeForSession(state, 'session-a'), state)
  assert.equal(badgeForSession(state, 'session-b'), null)
  assert.equal(badgeForSession(state, undefined), null)
  assert.equal(badgeForSession(null, 'session-a'), null)
})

test('same badge view suppresses identical polling renders', () => {
  const first = {
    sessionId: 's', ok: true, enabled: true, showBadge: true,
    last: { mode: 'auto', effort: 'high', tier: 'high', stepClass: 'engineering', reason: 'x' },
  }
  assert.equal(sameBadgeState(first, { ...first, last: { ...first.last } }), true)
  assert.equal(sameBadgeState(first, { ...first, last: { ...first.last, effort: 'low' } }), false)
  assert.equal(sameBadgeState(first, { ...first, showBadge: false }), false)
  assert.equal(sameBadgeState(first, { ...first, sessionId: 'other' }), false)
  // 0.2.16 telemetry is part of the rendered decision.
  const ranked = { ...first, last: { ...first.last, originClass: 'engineering', targetRank: 5, targetTier: 'xhigh', mapping: 'down' } }
  assert.equal(sameBadgeState(ranked, { ...ranked, last: { ...ranked.last } }), true)
  assert.equal(sameBadgeState(ranked, { ...ranked, last: { ...ranked.last, targetRank: 4 } }), false)
  assert.equal(sameBadgeState(ranked, { ...ranked, last: { ...ranked.last, mapping: 'up' } }), false)
})

test('badge shows the ACTUAL effort, never the target tier as a fallback', () => {
  assert.equal(badgeEffortText({ effort: 'high', tier: 'max' }), 'high')
  assert.equal(badgeEffortText({ effort: null, tier: 'off' }), '')
  assert.equal(badgeEffortText({ effort: undefined, tier: 'high' }), '')
  assert.equal(badgeEffortText(null), '')
})
