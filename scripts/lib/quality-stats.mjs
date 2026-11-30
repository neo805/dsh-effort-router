/**
 * Offline quality statistics for QualityContract-v1.
 *
 * This module is the ONLY place allowed to look at both arms at once: the
 * plugin process stays a deterministic baseline scheduler. The decision rule is
 * the maintainer's lexicographic contract:
 *
 *   1. a candidate may only be preferred when its ordinary tool-error rate is
 *      equivalent — the posterior probability that the true difference lies in
 *      the OPEN (-5pp, +5pp) interval is at least 0.95. Exactly 5pp is not
 *      equivalence, and a wide posterior is not equivalence either;
 *   2. among equivalent arms the LOWER actual advertised intensity wins;
 *   3. otherwise the baseline is kept (quality first, efficiency second);
 *   4. severe failures / hard violations veto any ordinary-error gain;
 *   5. a historical replay has no counterfactual arm at all and can never
 *      authorise a change.
 *
 * Nothing here is imported by the runtime plugin.
 */

export const EQUIVALENCE_MARGIN = 0.05
export const EQUIVALENCE_CONFIDENCE = 0.95
const PRIOR = 1

/** Strict open interval: |delta| < 0.05. Exactly 5pp is outside it. */
export function inEquivalenceRegion(delta) {
  return Number.isFinite(delta) && Math.abs(delta) < EQUIVALENCE_MARGIN
}

function finiteOrThrow(value, what) {
  const n = Number(value)
  if (!Number.isFinite(n) || n < 0) throw new Error(what + ' must be a finite non-negative number')
  return n
}

/**
 * Per-arm summary of prospective observations. Censored rows count as
 * assignments but never as trials: "no tool call" is missing evidence, not a
 * clean success. Intensity uses every assignment that actually ran.
 *
 * Strict on purpose: the offline report is evidence for a scheduling change, so
 * a malformed row (unknown status, non-finite / fractional / negative counter,
 * errors without calls, censored rows carrying evidence, a status that
 * contradicts its counters) aborts the report instead of being coerced into a
 * nicer-looking number.
 */
const STATUSES = Object.freeze(['clean', 'error', 'censored', 'severe', 'hard-violation'])

function counterOf(row, field) {
  const raw = row[field]
  if (raw === undefined || raw === null) return 0
  const n = Number(raw)
  if (!Number.isFinite(n) || n < 0 || !Number.isInteger(n)) {
    throw new Error(field + ' must be a finite non-negative integer')
  }
  return n
}

export function summarizeQualityOutcomes(rows) {
  if (!Array.isArray(rows)) throw new Error('rows must be an array')
  const out = {}
  for (const row of rows) {
    if (!row || typeof row !== 'object') throw new Error('quality row must be an object')
    const status = row.status
    if (!STATUSES.includes(status)) throw new Error('unknown quality status "' + String(status) + '"')
    const arm = typeof row.arm === 'string' && row.arm ? row.arm : 'unknown'
    const toolCalls = counterOf(row, 'toolCalls')
    const toolErrors = counterOf(row, 'toolErrors')
    const severeFailures = counterOf(row, 'severeFailures')
    const hardViolations = counterOf(row, 'hardViolations')
    if (toolErrors > toolCalls) throw new Error('toolErrors cannot exceed toolCalls')
    if ((severeFailures > 0 || hardViolations > 0) && toolCalls === 0) {
      throw new Error('severe/hard outcomes need at least one tool call')
    }
    if (status === 'censored') {
      if (toolCalls !== 0 || toolErrors !== 0 || severeFailures !== 0 || hardViolations !== 0) {
        throw new Error('a censored outcome cannot carry evidence')
      }
    } else if (status === 'clean') {
      if (toolCalls === 0 || toolErrors !== 0 || severeFailures !== 0 || hardViolations !== 0) {
        throw new Error('a clean outcome must have calls and no failures')
      }
    } else if (status === 'error') {
      if (toolErrors === 0) throw new Error('an error outcome must record a tool error')
    } else if (status === 'severe') {
      if (severeFailures === 0) throw new Error('a severe outcome must record a severe failure')
    } else if (status === 'hard-violation') {
      if (hardViolations === 0) throw new Error('a hard-violation outcome must record a violation')
    }
    if (!out[arm]) {
      out[arm] = {
        assignments: 0, trials: 0, errors: 0, censored: 0,
        actualRankSum: 0, intensityCount: 0,
        severeFailures: 0, hardViolations: 0,
      }
    }
    const bucket = out[arm]
    bucket.assignments += 1
    const rank = Number(row.actualRank)
    if (!Number.isFinite(rank)) throw new Error('actualRank must be a finite number')
    bucket.actualRankSum += rank
    bucket.intensityCount += 1
    if (status === 'censored') {
      bucket.censored += 1
      continue
    }
    bucket.trials += 1
    if (status === 'error' || status === 'severe' || status === 'hard-violation') bucket.errors += 1
    // Count each severe/hard outcome ONCE. The status and the counter describe
    // the same result, so adding them would double the veto evidence.
    bucket.severeFailures += Math.max(status === 'severe' ? 1 : 0, severeFailures)
    bucket.hardViolations += Math.max(status === 'hard-violation' ? 1 : 0, hardViolations)
  }
  for (const bucket of Object.values(out)) {
    bucket.meanActualRank = bucket.intensityCount > 0 ? bucket.actualRankSum / bucket.intensityCount : null
  }
  return out
}

// ---- regularized incomplete beta (Numerical Recipes, Lentz) ----------------

function lnGamma(x) {
  const coefficients = [
    76.18009172947146, -86.50532032941677, 24.01409824083091,
    -1.231739572450155, 0.1208650973866179e-2, -0.5395239384953e-5,
  ]
  let y = x
  let tmp = x + 5.5
  tmp -= (x + 0.5) * Math.log(tmp)
  let ser = 1.000000000190015
  for (const c of coefficients) {
    y += 1
    ser += c / y
  }
  return -tmp + Math.log((2.5066282746310005 * ser) / x)
}

function betaContinuedFraction(a, b, x) {
  const tiny = 1e-300
  const qab = a + b
  const qap = a + 1
  const qam = a - 1
  let c = 1
  let d = 1 - (qab * x) / qap
  if (Math.abs(d) < tiny) d = tiny
  d = 1 / d
  let h = d
  for (let m = 1; m <= 300; m += 1) {
    const m2 = 2 * m
    let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2))
    d = 1 + aa * d
    if (Math.abs(d) < tiny) d = tiny
    c = 1 + aa / c
    if (Math.abs(c) < tiny) c = tiny
    d = 1 / d
    h *= d * c
    aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2))
    d = 1 + aa * d
    if (Math.abs(d) < tiny) d = tiny
    c = 1 + aa / c
    if (Math.abs(c) < tiny) c = tiny
    d = 1 / d
    const del = d * c
    h *= del
    if (Math.abs(del - 1) < 1e-12) break
  }
  return h
}

/** P(X <= x) for Beta(a, b). */
export function betaCdf(x, a, b) {
  if (!(a > 0) || !(b > 0)) throw new Error('beta parameters must be positive')
  if (!Number.isFinite(x)) return NaN
  if (x <= 0) return 0
  if (x >= 1) return 1
  const front = Math.exp(lnGamma(a + b) - lnGamma(a) - lnGamma(b) + a * Math.log(x) + b * Math.log(1 - x))
  if (x < (a + 1) / (a + b + 2)) return (front * betaContinuedFraction(a, b, x)) / a
  return 1 - (front * betaContinuedFraction(b, a, 1 - x)) / b
}

/** P(X = x) density for Beta(a, b). */
export function betaPdf(x, a, b) {
  if (x <= 0 || x >= 1) return 0
  return Math.exp(lnGamma(a + b) - lnGamma(a) - lnGamma(b) + (a - 1) * Math.log(x) + (b - 1) * Math.log(1 - x))
}

function betaParams(bucket) {
  const trials = Math.max(0, Math.round(bucket.trials))
  const errors = Math.max(0, Math.round(bucket.errors))
  return [PRIOR + errors, PRIOR + trials - errors]
}

/** Simpson integration of f over [lo, hi]. */
function simpson(f, lo, hi, steps = 512) {
  if (!(hi > lo)) return 0
  const n = steps % 2 === 0 ? steps : steps + 1
  const h = (hi - lo) / n
  let sum = f(lo) + f(hi)
  for (let i = 1; i < n; i += 1) sum += f(lo + i * h) * (i % 2 === 0 ? 2 : 4)
  return (sum * h) / 3
}

/**
 * Integrate a functional against a Beta(a, b) density. A fixed [0, 1] grid is
 * useless at n > 1000 (the posterior is narrower than the grid), so the window
 * is the posterior mean ± 8 sd, clipped to the support.
 */
function integrateAgainstBeta(fn, a, b, steps = 4096) {
  const mean = a / (a + b)
  const variance = (mean * (1 - mean)) / (a + b + 1)
  const sd = Math.sqrt(Math.max(variance, 0))
  const lo = Math.max(0, mean - 8 * sd)
  const hi = Math.min(1, mean + 8 * sd)
  if (!(hi > lo)) return fn(mean)
  return simpson(fn, lo, hi, steps)
}

function meanOf(bucket) {
  const rank = Number(bucket.meanActualRank)
  if (Number.isFinite(rank)) return rank
  const sum = Number(bucket.actualRankSum)
  const count = Number(bucket.intensityCount)
  if (Number.isFinite(sum) && Number.isFinite(count) && count > 0) return sum / count
  return null
}

/**
 * Compare two arm summaries. Returns the decision plus the evidence behind it.
 *
 * `source` is validated, because the word "source" is the whole difference
 * between counterfactual evidence and a story: a replay has no candidate arm at
 * all, a shadow run never scheduled the candidate, and an experiment whose
 * windows all closed without a single tool call has no trials either. All three
 * report `comparable: false` and keep the baseline.
 */
export const EVIDENCE_SOURCES = Object.freeze(['prospective', 'replay', 'shadow'])

export function compareQualityArms({ baseline, candidate, margin = EQUIVALENCE_MARGIN, source = 'prospective' } = {}) {
  if (!baseline || !candidate) throw new Error('compareQualityArms needs both baseline and candidate summaries')
  if (!EVIDENCE_SOURCES.includes(source)) {
    throw new Error('unsupported evidence source "' + String(source) + '"')
  }
  if (!Number.isFinite(margin) || margin <= 0 || margin >= 1) {
    throw new Error('margin must be a finite probability in (0, 1)')
  }
  for (const bucket of [baseline, candidate]) {
    const trials = finiteOrThrow(bucket.trials ?? 0, 'trials')
    const errors = finiteOrThrow(bucket.errors ?? 0, 'errors')
    if (!Number.isInteger(trials) || !Number.isInteger(errors)) {
      throw new Error('trials and errors must be integers')
    }
    if (errors > trials) throw new Error('errors cannot exceed trials')
    if ((bucket.severeFailures ?? 0) > 0 && trials === 0) {
      throw new Error('safety evidence requires at least one trial')
    }
  }
  const baseMean = meanOf(baseline)
  const candMean = meanOf(candidate)
  const result = {
    comparable: source === 'prospective',
    equivalent: false,
    equivalenceProbability: 0,
    decision: 'baseline',
    reason: 'inconclusive',
    candidateAccepted: false,
    baseline: { meanActualRank: baseMean, trials: baseline.trials ?? 0, errors: baseline.errors ?? 0 },
    candidate: { meanActualRank: candMean, trials: candidate.trials ?? 0, errors: candidate.errors ?? 0 },
  }

  if (source !== 'prospective') {
    result.reason = 'no-counterfactual'
    return result
  }
  if ((candidate.severeFailures ?? 0) > 0 || (candidate.hardViolations ?? 0) > 0) {
    result.reason = 'safety-veto'
    return result
  }
  // Nothing but closed, evidence-free windows on BOTH sides: there is no
  // counterfactual to compare, and a prior-only posterior must not be dressed
  // up as a measured equivalence.
  if ((baseline.trials ?? 0) === 0 && (candidate.trials ?? 0) === 0) {
    result.comparable = false
    result.reason = 'no-counterfactual'
    return result
  }

  const [ab, bb] = betaParams(baseline)
  const [ac, bc] = betaParams(candidate)
  const pdfBase = (x) => betaPdf(x, ab, bb)
  // P(|p_c - p_b| < margin) and P(p_c < p_b), both integrated over p_b.
  const equivalenceProbability = integrateAgainstBeta((x) => {
    const hi = Math.min(1, x + margin)
    const lo = Math.max(0, x - margin)
    return (betaCdf(hi, ac, bc) - betaCdf(lo, ac, bc)) * pdfBase(x)
  }, ab, bb)
  const candidateBetterProbability = integrateAgainstBeta((x) => betaCdf(x, ac, bc) * pdfBase(x), ab, bb)
  result.equivalenceProbability = equivalenceProbability

  // Ordinary-error equivalence is a GATE, not a leaderboard: a candidate with
  // fewer errors but a wider posterior (or a real improvement) is not accepted.
  // Quality first, efficiency second — and only inside the margin.
  if (equivalenceProbability >= EQUIVALENCE_CONFIDENCE) {
    result.equivalent = true
    if (baseMean !== null && candMean !== null && candMean < baseMean) {
      result.decision = 'candidate'
      result.reason = 'equivalent-lower-intensity'
      result.candidateAccepted = true
    } else {
      result.decision = 'baseline'
      result.reason = 'equivalent-not-cheaper'
    }
    return result
  }
  if (1 - candidateBetterProbability >= EQUIVALENCE_CONFIDENCE) {
    result.decision = 'baseline'
    result.reason = 'higher-error'
    return result
  }
  result.reason = 'inconclusive'
  return result
}

const STRATA_KEY_FIELDS = Object.freeze(['modelHash', 'origin', 'subagent', 'budgetBand'])
const WEIGHT_EPSILON = 1e-6

/**
 * Preregistered stratified comparison.
 *
 * Pooling Bernoulli counts across heterogeneous strata (different models, root
 * vs subagent, different budget bands) would let Simpson's paradox decide the
 * experiment. Instead every stratum is compared on its own terms, the caller's
 * PRE-REGISTERED weights aggregate only the rates and the mean actual intensity,
 * and any stratum that is inconclusive or unsafe keeps the overall baseline.
 * The aggregate deliberately exposes no `errors`/`trials` counts: inventing them
 * from weighted rates would manufacture evidence that was never observed.
 */
export function compareQualityStrata({ source = 'prospective', strata, margin = EQUIVALENCE_MARGIN } = {}) {
  if (!EVIDENCE_SOURCES.includes(source)) {
    throw new Error('unsupported evidence source "' + String(source) + '"')
  }
  if (!Array.isArray(strata) || strata.length === 0) throw new Error('strata must be a non-empty array')
  let weightSum = 0
  const rows = strata.map((stratum) => {
    if (!stratum || typeof stratum !== 'object') throw new Error('strata entry must be an object')
    const key = stratum.key
    if (!key || typeof key !== 'object') throw new Error('strata entry is missing its identity key')
    for (const field of STRATA_KEY_FIELDS) {
      const expected = field === 'subagent' ? 'boolean' : 'string'
      if (typeof key[field] !== expected || (expected === 'string' && !key[field])) {
        throw new Error('strata identity requires ' + field)
      }
    }
    const weight = Number(stratum.weight)
    if (!Number.isFinite(weight) || weight <= 0) {
      throw new Error('strata weight must be a finite positive number')
    }
    weightSum += weight
    const comparison = compareQualityArms({
      baseline: stratum.baseline, candidate: stratum.candidate, margin, source,
    })
    return {
      key: {
        modelHash: key.modelHash, origin: key.origin,
        subagent: key.subagent, budgetBand: key.budgetBand,
      },
      weight,
      comparison,
    }
  })
  if (Math.abs(weightSum - 1) > WEIGHT_EPSILON) {
    throw new Error('strata weights must sum to 1 (got ' + weightSum + ')')
  }

  let baselineErrorRate = 0
  let candidateErrorRate = 0
  let baselineMeanActualRank = 0
  let candidateMeanActualRank = 0
  let ratesAvailable = true
  let ranksAvailable = true
  for (const row of rows) {
    const base = row.comparison.baseline
    const cand = row.comparison.candidate
    if (base.trials > 0 && cand.trials > 0) {
      baselineErrorRate += row.weight * (base.errors / base.trials)
      candidateErrorRate += row.weight * (cand.errors / cand.trials)
    } else {
      ratesAvailable = false
    }
    if (base.meanActualRank !== null && cand.meanActualRank !== null) {
      baselineMeanActualRank += row.weight * base.meanActualRank
      candidateMeanActualRank += row.weight * cand.meanActualRank
    } else {
      ranksAvailable = false
    }
  }
  const round = (value) => Number(value.toFixed(6))
  const comparable = rows.every((row) => row.comparison.comparable)
  const anySafetyVeto = rows.some((row) => row.comparison.reason === 'safety-veto')
  const allCandidate = rows.every((row) => row.comparison.decision === 'candidate')
  let reason = 'inconclusive'
  if (!comparable) reason = 'no-counterfactual'
  else if (anySafetyVeto) reason = 'safety-veto'
  else if (allCandidate) reason = 'equivalent-lower-intensity'
  const decision = comparable && allCandidate && !anySafetyVeto ? 'candidate' : 'baseline'

  return {
    source,
    comparable,
    strata: rows,
    overall: {
      comparable,
      decision,
      reason,
      baselineErrorRate: ratesAvailable ? round(baselineErrorRate) : null,
      candidateErrorRate: ratesAvailable ? round(candidateErrorRate) : null,
      baselineMeanActualRank: ranksAvailable ? round(baselineMeanActualRank) : null,
      candidateMeanActualRank: ranksAvailable ? round(candidateMeanActualRank) : null,
    },
  }
}