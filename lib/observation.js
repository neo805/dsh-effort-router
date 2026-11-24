/**
 * The ONE place a decision becomes a telemetry row.
 *
 * Both request paths (0.2.2 `agent/pre-step` capture and the 0.2.1
 * `agent/request` rewrite) used to spell this field list out twice, which is
 * how a display rounding (`Math.round(x*100)/100`) became the only record of a
 * weighted sum. Replay then re-derived a different rung than the live run
 * (0.3*6 = 1.7999999999999998 -> +1 live, 1.8 -> +2 after replay), so the
 * calibration corpus disagreed with the engine it claimed to describe.
 *
 * `weightedErrors`/`weightedRepeats` stay as the rounded DISPLAY values (the
 * badge and the human log read them), and the exact raw sums travel beside them
 * for replay, offline calibration and quality analysis. Nothing here decides
 * anything: it is a pure projection of (decision, signals).
 */

function finite(value, fallback) {
  const n = Number(value)
  return Number.isFinite(n) ? n : fallback
}

function rounded(value) {
  return Math.round(value * 100) / 100
}

/**
 * @param {{baseClass?: string, stepClass?: string|null}} decision
 * @param {object} signals  the shape returned by signals.collect()
 */
export function decisionObservation(decision, signals) {
  const sig = signals && typeof signals === 'object' ? signals : {}
  const baseClass = decision && typeof decision.baseClass === 'string' ? decision.baseClass : 'standard'
  const stepClass = decision && typeof decision.stepClass === 'string' ? decision.stepClass : null
  const rawErrors = finite(sig.weightedErrors, 0)
  const rawRepeats = finite(sig.weightedRepeats, 0)
  const briefVolume = finite(sig.briefVolume, 0)
  const toolVolume = finite(sig.toolVolume, 0)
  return {
    originClass: baseClass,
    stepClass,
    warmup: sig.warmup === true,
    briefTokens: finite(sig.briefTokens, 0),
    briefEffective: finite(sig.briefEffective, 0),
    briefVolume,
    briefVolumeRaw: finite(sig.briefVolumeRaw, briefVolume),
    toolVolume,
    toolVolumeRaw: finite(sig.toolVolumeRaw, toolVolume),
    windowErrors: finite(sig.taskErrors, 0),
    windowRepeats: finite(sig.taskRepeats, 0),
    weightedErrors: rounded(rawErrors),
    weightedRepeats: rounded(rawRepeats),
    // Exact, unrounded sums: replay must reproduce the live decision.
    weightedErrorsRaw: rawErrors,
    weightedRepeatsRaw: rawRepeats,
    errorSources: sig.errorSources,
    contextPressure: sig.pressure,
    sessionTokens: sig.sessionTokens,
    projectionsAvailable: sig.projectionsAvailable === true,
    contextPressureAvailable: sig.contextPressureAvailable === true,
    tokenUsageAvailable: sig.tokenUsageAvailable === true,
    todosAvailable: sig.todosAvailable === true,
    todosCount: sig.todosCount,
    todoTransitions: sig.todoTransitions,
    todoBump: sig.todoBump === 1,
    subagentReturn: sig.subagentReturn === 1,
    compaction: sig.compaction === 1,
    carry: sig.carry,
    consecSameTool: sig.consecSameTool,
    frugal: sig.frugal === true,
    frugalWhy: sig.frugal ? sig.frugalWhy || null : null,
  }
}