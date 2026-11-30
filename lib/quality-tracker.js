/**
 * QualityContract-v1 forward-window tracker.
 *
 * The scheduling decision happens BEFORE the outcome exists, so the observation
 * cannot be written in one shot: an assignment is opened with `censored`
 * counters and finalized in place when its H window closes. This module is the
 * single place that decides which tool results may contribute evidence, and it
 * is host-agnostic on purpose so the modern and legacy seams share one rule:
 *
 *   lower bound: the decision step itself, but only results observed strictly
 *                after the decision's own event watermark (plan B: a same-step
 *                tool error does belong to the decision that preceded it);
 *   upper bound: `decisionStep + horizonSteps`, inclusive;
 *   each result key contributes at most once per assignment.
 *
 * Nothing here touches scheduling. A tracker error can only lose an
 * observation, never change a route.
 */
import { countQualityResult, qualityStatusOf, sanitizeQualityRecord } from './quality.js'

export function createQualityTracker({ onFinalize } = {}) {
  /** id -> open assignment (insertion order = decision order) */
  const open = new Map()

  const finalize = (entry) => {
    if (!entry || entry.closed) return
    entry.closed = true
    open.delete(entry.id)
    let record
    try {
      record = sanitizeQualityRecord({
        ...entry.record,
        status: qualityStatusOf(entry.counters),
        toolCalls: entry.counters.toolCalls,
        toolErrors: entry.counters.toolErrors,
        severeFailures: entry.counters.severeFailures,
        hardViolations: entry.counters.hardViolations,
      })
    } catch (_invalid) {
      return
    }
    if (typeof onFinalize !== 'function') return
    try {
      onFinalize(record)
    } catch (_persistFailed) {
      // The caller's sink is advisory; the tracker must keep draining.
    }
  }

  const inWindow = (entry, step) => {
    if (!Number.isFinite(step)) return false
    if (step < entry.decisionStep) return false
    return step <= entry.decisionStep + entry.horizonSteps
  }

  return {
    /** Open an assignment; `record` must already be sanitized. */
    open(record) {
      const clean = sanitizeQualityRecord(record)
      open.set(clean.id, {
        id: clean.id,
        sessionHash: clean.sessionHash,
        decisionStep: clean.decisionStep,
        decisionEventSeq: clean.decisionEventSeq,
        horizonSteps: clean.horizonSteps,
        record: clean,
        counters: {
          toolCalls: clean.toolCalls,
          toolErrors: clean.toolErrors,
          severeFailures: clean.severeFailures,
          hardViolations: clean.hardViolations,
        },
        seen: new Set(),
        closed: false,
      })
      return clean
    },
    /**
     * Fold tool results observed at `step` into every open assignment of the
     * same session whose window still admits them.
     */
    observe({ sessionHash, step, results } = {}) {
      if (open.size === 0 || !Array.isArray(results) || results.length === 0) return 0
      let counted = 0
      for (const entry of open.values()) {
        if (entry.closed || entry.sessionHash !== sessionHash) continue
        if (!inWindow(entry, step)) continue
        for (const result of results) {
          if (!result || typeof result !== 'object') continue
          const key = typeof result.key === 'string' && result.key ? result.key : null
          if (!key || entry.seen.has(key)) continue
          const seq = Number(result.eventSeq)
          if (!Number.isFinite(seq) || seq <= entry.decisionEventSeq) continue
          entry.seen.add(key)
          countQualityResult(entry.counters, result)
          counted += 1
        }
      }
      return counted
    },
    /** Finalize every assignment whose window ends before `nextStep`. */
    closeWindows(nextStep) {
      if (!Number.isFinite(nextStep)) return
      for (const entry of [...open.values()]) {
        if (nextStep > entry.decisionStep + entry.horizonSteps) finalize(entry)
      }
    },
    /** Finalize everything still open for one session (turn/end, disposal). */
    finalizeSession(sessionHash) {
      for (const entry of [...open.values()]) {
        if (entry.sessionHash === sessionHash) finalize(entry)
      }
    },
    finalizeAll() {
      for (const entry of [...open.values()]) finalize(entry)
    },
    get size() {
      return open.size
    },
  }
}