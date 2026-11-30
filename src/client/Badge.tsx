/**
 * dsh-effort-router — composer badge (conversation.input.right).
 *
 * One compact pill next to the model selector: the mode and the effort the
 * LAST step of this session ran with, with the scheduler's step class and
 * decision reason in the tooltip. Data comes from the read-only host route
 * GET /effort-router/state?sessionId=…, polled only while the tab is visible.
 * The native selector remains the control — this badge is deliberately
 * read-only so the composer never gains a second effort input.
 *
 * Before the session's first decision the pill shows the NATIVE selection the
 * host reports (a concrete pick, or the logical Auto), and Unknown when the
 * host cannot report one. The host's public streams (projection + durable
 * event) invalidate a read immediately; the timer is only a fallback.
 */
import { useEffect, useState } from 'react'
import { badgeEffortText, badgeForSession, sameBadgeState } from './badge-state.js'

/** The native selection a session will run with before its first decision. */
interface NativeSelection {
  mode?: string
  effort?: string | null
}

interface DecisionState {
  /** Locally stamped owner; never part of the host payload contract. */
  sessionId?: string
  ok: boolean
  enabled: boolean
  /** Config `showBadge`: false hides the pill (display gate, scheduling is unaffected). */
  showBadge?: boolean
  last: {
    mode?: string
    effort?: string | null
    tier?: string | null
    targetTier?: string | null
    targetRank?: number | null
    originClass?: string | null
    mapping?: string | null
    /** @deprecated rc.5: drifted classes are no longer fabricated. */
    stepClass?: string | null
    reason?: string
  } | null
  selection?: NativeSelection | null
}

/** The host's public per-session streams ({ sessionId } request, AbortSignal). */
interface StreamSource {
  observeProjections?: (request: { sessionId: string }, signal: AbortSignal) => AsyncIterable<any>
  observeEvent?: (request: { sessionId: string }, signal: AbortSignal) => AsyncIterable<any>
}

const POLL_MS = 2500

/**
 * Does this stream frame invalidate the pill? A native pick or the header that
 * stamped a routed request does; an unrelated projection or a step boundary
 * does not (reading on every step would multiply the route traffic for nothing).
 */
function invalidatesBadge(frame: any): boolean {
  if (!frame || typeof frame !== 'object') return false
  if (frame.type === 'projection') {
    const changes = Array.isArray(frame.changes) ? frame.changes : []
    return changes.some((change: any) => change && change.key === 'modelSelection')
  }
  if (frame.type === 'event') {
    const event = frame.event
    if (!event || typeof event !== 'object') return false
    return event.type === 'request/header' || event.type === 'model/selection'
  }
  return false
}

export function Badge(props: {
  sessionId?: string
  t: (key: string) => string
  /** Pushed revision: a new value aborts the in-flight read and re-reads now. */
  revision?: number
  /** Public host streams; absent in a static render, where only the poll runs. */
  watch?: StreamSource
}) {
  const { sessionId, t, revision: pushedRevision, watch } = props
  const [state, setState] = useState<DecisionState | null>(null)
  const [streamRevision, setStreamRevision] = useState(0)

  // Native state changes are the honest invalidation source: subscribe to the
  // session's public streams and re-read on the frames that can change what the
  // pill says. Both streams are aborted together on unmount and on a switch.
  useEffect(() => {
    if (!sessionId || !watch) return
    const controller = new AbortController()
    const bump = () => {
      if (!controller.signal.aborted) setStreamRevision((value) => value + 1)
    }
    const drain = (open: () => AsyncIterable<any>) => {
      const run = async () => {
        try {
          for await (const frame of open()) {
            if (invalidatesBadge(frame)) bump()
          }
        } catch {
          // A closed or failing stream simply stops invalidating; the timer
          // still guarantees a read while the tab is visible.
        }
      }
      void run()
    }
    const request = { sessionId }
    try {
      if (typeof watch.observeProjections === 'function') {
        drain(() => watch.observeProjections!(request, controller.signal))
      }
      if (typeof watch.observeEvent === 'function') {
        drain(() => watch.observeEvent!(request, controller.signal))
      }
    } catch {
      // The streams are optional; the poll below is the fallback.
    }
    return () => { controller.abort() }
  }, [sessionId, watch])

  const revision = typeof pushedRevision === 'number' ? pushedRevision : streamRevision

  useEffect(() => {
    if (!sessionId) return
    // Switching back must not briefly repaint the previous session's cached
    // decision: ownership is re-established by the next response.
    setState(null)
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined
    // One controller per effect run: unmount, a session switch and a revision
    // bump all abort the in-flight read so a late response can never repaint a
    // state it no longer describes.
    const controller = new AbortController()
    const hidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden'
    const clearTimer = () => {
      if (timer === undefined) return
      clearTimeout(timer)
      timer = undefined
    }
    const tick = async () => {
      if (stopped) return
      // A hidden document owns no timer and no request: visibilitychange
      // re-arms the cycle, so there is nothing to spin on here.
      if (hidden()) return
      try {
        const response = await fetch(
          '/effort-router/state?view=badge&sessionId=' + encodeURIComponent(sessionId),
          { cache: 'no-store', signal: controller.signal },
        )
        if (response.ok) {
          const json = (await response.json()) as DecisionState
          const next = { ...json, sessionId }
          if (!stopped && !controller.signal.aborted) {
            setState((previous) => (sameBadgeState(previous, next) ? previous : next))
          }
        }
      } catch {
        // The route is best-effort; a failed poll keeps the last known state.
      }
      if (!stopped && !hidden()) timer = setTimeout(tick, POLL_MS)
    }
    // Sleep on hide (dropping the pending tick), refresh immediately on show:
    // the pill is a status readout, so waking must not wait a whole interval.
    const onVisibilityChange = () => {
      if (stopped) return
      if (hidden()) {
        clearTimer()
        return
      }
      clearTimer()
      void tick()
    }
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', onVisibilityChange)
    }
    void tick()
    return () => {
      stopped = true
      controller.abort()
      clearTimer()
      if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
        document.removeEventListener('visibilitychange', onVisibilityChange)
      }
    }
  }, [sessionId, revision])

  const owned = badgeForSession(state, sessionId)
  if (!owned || owned.ok !== true || owned.enabled !== true || owned.showBadge === false) return null

  const last = owned.last
  const selection = owned.selection || null
  // A recorded decision always wins: it is what actually ran. Before the first
  // decision the native selection is the honest display.
  const shown: NativeSelection | null = last || selection
  const modeKey = shown && typeof shown.mode === 'string' ? shown.mode : ''
  const modeLabel = !shown
    ? t('badge.unknown')
    : // 'manual-stripped' counts as a manual pick (the level was refused by the model)
      modeKey === 'manual' || modeKey === 'manual-stripped' ? t('badge.manual')
      : modeKey === 'default' ? t('badge.default')
      : modeKey === 'subagent' ? t('badge.subagent')
      : modeKey === 'poisoned' ? t('badge.poisoned')
      : modeKey === 'poisoned-unsupported' ? t('badge.poisonedUnsupported')
      : modeKey === 'unsupported' ? t('badge.unsupported')
      : modeKey === 'auto' ? t('badge.auto')
      : t('badge.unknown')
  const effort = badgeEffortText(shown)
  const label = shown ? modeLabel + (effort ? ' · ' + effort : '') : modeLabel

  const tooltip = !last
    ? t('badge.none')
    : [
        last.originClass ? `origin: ${last.originClass}` : (last.stepClass ? `class: ${last.stepClass}` : ''),
        last.targetTier
          ? `target: ${last.targetTier}${last.targetRank === null || last.targetRank === undefined ? '' : ` (rank ${last.targetRank})`}`
          : '',
        last.mapping ? `mapping: ${last.mapping}` : '',
        last.reason || '',
      ].filter(Boolean).join('\n')

  return (
    <span className="er-badge" data-on="true" title={tooltip}>
      <span className="er-badge-dot" />
      {label}
    </span>
  )
}