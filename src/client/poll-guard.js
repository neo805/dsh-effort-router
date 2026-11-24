/**
 * Generation guard for the trajectory poller (plain ESM, unit-testable).
 *
 * A fetch started for session A can resolve after the pane switched to B. A
 * clear-on-switch alone cannot stop it: the stale body then rewrites the global
 * anchor table and repaints B with A's per-session `assistant/turn/step`
 * coordinates. Every request captures a snapshot; a response may be applied
 * only while that snapshot is still current.
 *
 * Identity is the conversation session. The merged tool-call hint that once
 * served as a fallback identity was removed in 0.2.19: the anchor route is
 * always session-scoped (`if (token.sessionId) params.set('sessionId', …)`) and
 * nothing set the hint, so it could only ever compare null to null.
 */
export function createPollGuard() {
  let generation = 0
  let sessionId = null

  return {
    updateSession(next) {
      const value = typeof next === 'string' && next !== '' ? next : null
      if (value === sessionId) return false
      sessionId = value
      generation += 1
      return true
    },
    snapshot() {
      return { generation, sessionId }
    },
    isCurrent(token) {
      return !!token
        && token.generation === generation
        && token.sessionId === sessionId
    },
  }
}