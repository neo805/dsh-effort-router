/**
 * QualityContract-v1 — the parts that must live in the plugin process.
 *
 * The plugin stays a DETERMINISTIC baseline scheduler. This module only:
 *   1. freezes the experiment identity and its arms,
 *   2. assigns a parent task to one arm BEFORE any outcome exists (stable hash,
 *      inherited by children — no re-drawing after a bad step),
 *   3. derives a candidate policy config that cannot touch safety settings,
 *   4. classifies the fixed forward window into a binary tool-error outcome,
 *   5. strips everything that is not a whitelisted, body-free observation.
 *
 * No Bayesian inference, no ROPE, no threshold search, no online arm update:
 * those belong to the offline report (scripts/lib/quality-stats.mjs), which is
 * the only place allowed to look at both arms at once.
 */
import { createHash } from 'node:crypto'

export const QUALITY_CONTRACT = 'QualityContract-v1'

/** Arm keys that may override the deterministic baseline. */
const ARM_OVERRIDES = Object.freeze(['briefRamp', 'toolRamp', 'maxEscalations'])

/** Record fields this contract is allowed to persist. Nothing else. */
const RECORD_FIELDS = Object.freeze([
  'contract', 'id', 'at', 'experimentId', 'configVersion',
  'parentHash', 'sessionHash', 'modelHash',
  'arm', 'origin', 'subagent', 'budgetBand',
  'decisionStep', 'decisionEventSeq', 'horizonSteps',
  'targetRank', 'actualEffort', 'actualRank',
  'status', 'toolCalls', 'toolErrors', 'severeFailures', 'hardViolations',
])

const COUNTER_FIELDS = Object.freeze([
  'decisionStep', 'decisionEventSeq', 'horizonSteps', 'toolCalls', 'toolErrors',
  'severeFailures', 'hardViolations',
])

const RANK_FIELDS = Object.freeze(['targetRank', 'actualRank'])

const STRING_FIELDS = Object.freeze([
  'contract', 'experimentId', 'configVersion', 'parentHash', 'sessionHash', 'modelHash',
  'arm', 'origin', 'budgetBand', 'actualEffort', 'id',
])

const STATUS_VALUES = Object.freeze(['clean', 'error', 'censored', 'severe', 'hard-violation'])

/** SHA-256 hex of an arbitrary key. The raw key never leaves the process. */
export function hashQualityKey(value) {
  return createHash('sha256').update(String(value ?? '')).digest('hex')
}

function normalizeArm(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('quality arm must be an object')
  }
  const id = typeof raw.id === 'string' ? raw.id.trim() : ''
  if (!id) throw new Error('quality arm needs a non-empty id')
  const weight = raw.weight === undefined ? 1 : Number(raw.weight)
  if (!Number.isFinite(weight) || weight < 0) {
    throw new Error('quality arm "' + id + '" has an invalid weight')
  }
  const arm = { id, weight }
  for (const key of Object.keys(raw)) {
    if (key === 'id' || key === 'weight') continue
    if (!ARM_OVERRIDES.includes(key)) {
      throw new Error('quality arm override field "' + key + '" is unsupported: only '
        + ARM_OVERRIDES.join('/') + ' may differ between arms')
    }
    if (id === 'baseline') {
      // The baseline IS the deterministic production policy. Letting it carry a
      // ramp override would silently redefine production inside a "control" arm
      // and every comparison would be measured against a moved goalpost.
      throw new Error('quality arm "baseline" must not override ' + ARM_OVERRIDES.join('/'))
    }
    arm[key] = raw[key]
  }
  return arm
}

/**
 * Parse the `qualityArms` JSON string. Baseline is mandatory (it is the
 * deterministic production policy); every other arm may only override the
 * scheduling ramps or the error-channel cap.
 */
export function parseQualityArms(value) {
  let parsed = value
  if (typeof value === 'string') {
    try {
      parsed = JSON.parse(value)
    } catch (_invalid) {
      throw new Error('qualityArms is not valid JSON')
    }
  }
  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new Error('qualityArms must be a non-empty array')
  }
  const arms = parsed.map(normalizeArm)
  const ids = new Set()
  for (const arm of arms) {
    if (ids.has(arm.id)) throw new Error('duplicate quality arm "' + arm.id + '"')
    ids.add(arm.id)
  }
  if (!ids.has('baseline')) {
    throw new Error('qualityArms must contain the "baseline" arm')
  }
  return arms
}

/**
 * Stable, preregistered arm assignment. The same (experiment, parent task)
 * always lands on the same arm, and a child task that shares the parent key
 * inherits it instead of re-drawing mid-task.
 */
export function assignQualityArm({ experimentId, parentKey, arms } = {}) {
  if (!Array.isArray(arms) || arms.length === 0) {
    throw new Error('assignQualityArm needs a non-empty arm list')
  }
  const eligible = arms.filter((arm) => Number(arm.weight) > 0)
  if (eligible.length === 0) throw new Error('every quality arm has zero weight')
  const digest = hashQualityKey(String(experimentId ?? '') + '\u0000' + String(parentKey ?? ''))
  const bucket = parseInt(digest.slice(0, 8), 16) / 0x100000000
  const total = eligible.reduce((sum, arm) => sum + Number(arm.weight), 0)
  let cursor = bucket * total
  for (const arm of eligible) {
    cursor -= Number(arm.weight)
    if (cursor < 0) return { ...arm }
  }
  return { ...eligible[eligible.length - 1] }
}

/**
 * Candidate policy config: a shallow copy plus the arm's scheduling overrides.
 * routes / allowedEfforts / every safety key keep their REFERENCES, so a
 * candidate can never rewrite the safety envelope behind the user's back.
 */
export function qualityConfigForDecision(base, arm) {
  const out = { ...(base && typeof base === 'object' ? base : {}) }
  if (!arm || typeof arm !== 'object') return out
  for (const key of ARM_OVERRIDES) {
    if (!Object.hasOwn(arm, key)) continue
    const value = arm[key]
    out[key] = Array.isArray(value) ? [...value] : value
  }
  return out
}

/**
 * Frozen configuration identity for one experiment. The contract version alone
 * cannot identify an experiment: two different arm tables under the same
 * experiment id are different treatments and must not be pooled.
 */
export function qualityConfigVersion({ experimentId, arms, horizonSteps } = {}) {
  const canonical = JSON.stringify({
    contract: QUALITY_CONTRACT,
    experimentId: String(experimentId ?? ''),
    horizonSteps: Math.max(1, Math.round(Number(horizonSteps) || 1)),
    arms: (Array.isArray(arms) ? arms : []).map((arm) => {
      const copy = { id: String(arm && arm.id), weight: Number(arm && arm.weight) }
      for (const key of ARM_OVERRIDES) {
        if (arm && Object.hasOwn(arm, key)) copy[key] = arm[key]
      }
      return copy
    }),
  })
  return hashQualityKey(canonical).slice(0, 16)
}

/**
 * The single status rule shared by the online classifier and the offline
 * replay: a hard violation outranks a severe failure, which outranks "no
 * evidence at all" (censored), which outranks a plain tool error.
 */
export function qualityStatusOf(counters) {
  const hard = Number(counters && counters.hardViolations) || 0
  const severe = Number(counters && counters.severeFailures) || 0
  const calls = Number(counters && counters.toolCalls) || 0
  const errors = Number(counters && counters.toolErrors) || 0
  if (hard > 0) return 'hard-violation'
  if (severe > 0) return 'severe'
  if (calls === 0) return 'censored'
  if (errors > 0) return 'error'
  return 'clean'
}

/** Fold one observed result into a counter set (idempotent per caller). */
export function countQualityResult(counters, result) {
  const next = counters || {}
  next.toolCalls = (Number(next.toolCalls) || 0) + 1
  if (result && result.error === true) next.toolErrors = (Number(next.toolErrors) || 0) + 1
  if (result && result.severe === true) next.severeFailures = (Number(next.severeFailures) || 0) + 1
  if (result && result.hardViolation === true) next.hardViolations = (Number(next.hardViolations) || 0) + 1
  return next
}

/**
 * Classify one decision's forward window. Only NEW tool results — starting at
 * the decision step itself (plan B: `step >= decisionStep`) but strictly after
 * the decision's own event watermark, and not past `decisionStep + horizonSteps`
 * — may contribute evidence. Deduplicated by event sequence and restricted to
 * the decision's own branch generation. A window without tool calls is
 * `censored` (missing data), never a success.
 */
export function classifyQualityOutcome({ decisionStep, decisionEventSeq, decisionGeneration, horizonSteps, batches } = {}) {
  const step = Number(decisionStep)
  const watermark = Number(decisionEventSeq)
  const horizon = Math.max(1, Math.round(Number(horizonSteps) || 1))
  const counters = { toolCalls: 0, toolErrors: 0, severeFailures: 0, hardViolations: 0 }
  const seen = new Set()
  for (const batch of Array.isArray(batches) ? batches : []) {
    if (!batch || typeof batch !== 'object') continue
    const batchStep = Number(batch.step)
    if (!Number.isFinite(batchStep)) continue
    if (batchStep < step || batchStep > step + horizon) continue
    if (decisionGeneration !== undefined && batch.generation !== undefined
      && batch.generation !== decisionGeneration) continue
    if (batch.hardViolation === true) counters.hardViolations += 1
    for (const result of Array.isArray(batch.results) ? batch.results : []) {
      if (!result || typeof result !== 'object') continue
      const seq = Number(result.eventSeq)
      if (!Number.isFinite(seq) || seq <= watermark) continue
      if (seen.has(seq)) continue
      seen.add(seq)
      countQualityResult(counters, result)
    }
  }
  return { status: qualityStatusOf(counters), ...counters }
}

function checkNumber(field, value) {
  if (!Number.isFinite(value)) {
    throw new Error('quality record field "' + field + '" must be a finite number')
  }
  if (COUNTER_FIELDS.includes(field) && !Number.isInteger(value)) {
    throw new Error('quality record field "' + field + '" must be an integer')
  }
  if (RANK_FIELDS.includes(field) && (value < 0 || value > 6)) {
    // Advertised ranks are positional, so a 4-level model has 1.5/3/4.5/6:
    // fractional values are real evidence, only the 0..6 band is mandatory.
    throw new Error('quality record field "' + field + '" must be a rank in 0..6')
  }
  if (COUNTER_FIELDS.includes(field) && value < 0) {
    throw new Error('quality record field "' + field + '" must not be negative')
  }
}

/**
 * Whitelist one record before it can reach disk or the state route. Anything
 * that is not a counter, a hash, a fixed enum or a rank is rejected — the
 * store must never learn what the user or the model actually said.
 */
export function sanitizeQualityRecord(record) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) {
    throw new Error('quality record must be an object')
  }
  for (const key of Object.keys(record)) {
    if (!RECORD_FIELDS.includes(key)) {
      throw new Error('quality record field "' + key + '" is not in the whitelist')
    }
  }
  const out = {}
  for (const field of RECORD_FIELDS) {
    if (!Object.hasOwn(record, field)) continue
    const value = record[field]
    if (value === undefined) continue
    if (STRING_FIELDS.includes(field)) {
      if (typeof value !== 'string') throw new Error('quality record field "' + field + '" must be a string')
      out[field] = value
      continue
    }
    if (field === 'subagent') {
      if (typeof value !== 'boolean') throw new Error('quality record field "subagent" must be a boolean')
      out.subagent = value
      continue
    }
    if (field === 'status') {
      if (!STATUS_VALUES.includes(value)) throw new Error('quality record status "' + String(value) + '" is invalid')
      out.status = value
      continue
    }
    checkNumber(field, Number(value))
    out[field] = Number(value)
  }
  return out
}