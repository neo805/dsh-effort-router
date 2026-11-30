#!/usr/bin/env node
/**
 * Offline quality report for QualityContract-v1 observations.
 *
 *   node scripts/quality-report.mjs <observations.json> [options]
 *
 *   --candidate-arm <id>     advertised candidate arm id (default "candidate")
 *   --experiment-id <id>     select one experiment out of a merged export
 *   --strata f1,f2,...       preregistered strata identity fields
 *   --weights w1,w2,...      matching preregistered weights (must sum to 1)
 *
 * The input is the bounded, body-free log the plugin can write (or an export of
 * several of them): `{ source, contract, records }`. Output is deterministic
 * JSON on stdout. Nothing here runs in the plugin process, and replay / shadow
 * evidence is always reported as non-counterfactual.
 */
import { readFileSync } from 'node:fs'
import { QUALITY_CONTRACT } from '../lib/quality.js'
import {
  EQUIVALENCE_MARGIN, EVIDENCE_SOURCES, compareQualityArms, compareQualityStrata,
  summarizeQualityOutcomes,
} from './lib/quality-stats.mjs'

function fail(message) {
  process.stderr.write('[quality-report] ' + message + '\n')
  process.exit(1)
}

const argv = process.argv.slice(2)
const file = argv[0]
if (!file) fail('missing input file: node scripts/quality-report.mjs <observations.json>')

const options = { candidateArm: 'candidate', experimentId: null, strata: null, weights: null }
for (let index = 1; index < argv.length; index += 1) {
  const flag = argv[index]
  const value = argv[index + 1]
  if (flag === '--candidate-arm') options.candidateArm = value
  else if (flag === '--experiment-id') options.experimentId = value
  else if (flag === '--strata') options.strata = value
  else if (flag === '--weights') options.weights = value
  else fail('unknown argument "' + String(flag) + '"')
  if (value === undefined) fail('missing value for ' + flag)
  index += 1
}

let payload
try {
  payload = JSON.parse(readFileSync(file, 'utf8'))
} catch (error) {
  fail('invalid JSON input: ' + String((error && error.message) || error))
}

const records = payload && Array.isArray(payload.records) ? payload.records : null
if (!records) fail('invalid input: records must be an array')

const source = payload.source === undefined ? 'prospective' : payload.source
if (!EVIDENCE_SOURCES.includes(source)) {
  fail('unsupported evidence source "' + String(source) + '"')
}
const contract = payload.contract === undefined ? QUALITY_CONTRACT : payload.contract
if (contract !== QUALITY_CONTRACT) {
  fail('unsupported contract "' + String(contract) + '"')
}
if (!options.candidateArm || options.candidateArm === 'baseline') {
  fail('invalid --candidate-arm: the baseline arm is not a candidate')
}

// A merged export can hold several experiments; picking one arm across them
// would silently pool different treatments, so demand an explicit choice.
const experimentIds = [...new Set(records
  .map((row) => (row && typeof row.experimentId === 'string' ? row.experimentId : ''))
  .filter((id) => id !== ''))]
if (!options.experimentId && experimentIds.length > 1) {
  fail('input mixes ' + experimentIds.length + ' experiments ('
    + experimentIds.join(', ') + '); pass --experiment-id to isolate one')
}
const experimentId = options.experimentId || (experimentIds.length === 1 ? experimentIds[0] : '')
const selected = experimentId
  ? records.filter((row) => row && row.experimentId === experimentId)
  : records
if (selected.length === 0) fail('no observations for experiment "' + experimentId + '"')

const ARMS = [options.candidateArm, 'baseline']
const armRows = selected.filter((row) => row && ARMS.includes(row.arm))
if (armRows.length === 0) fail('no observations for arms baseline/' + options.candidateArm)

let summary
try {
  summary = summarizeQualityOutcomes(armRows)
} catch (error) {
  fail('invalid observation: ' + String((error && error.message) || error))
}
const baseline = summary.baseline
const candidate = summary[options.candidateArm]
if (!baseline || !candidate) {
  fail('invalid input: both a baseline and the "' + options.candidateArm + '" arm are required')
}

if (options.strata || options.weights) {
  if (!options.strata || !options.weights) fail('--strata and --weights must be provided together')
  const fields = options.strata.split(',').map((field) => field.trim()).filter(Boolean)
  const allowed = ['modelHash', 'origin', 'subagent', 'budgetBand']
  for (const field of fields) {
    if (!allowed.includes(field)) fail('unsupported strata field "' + field + '"')
  }
  const weights = options.weights.split(',').map((value) => Number(value.trim()))
  const groups = new Map()
  for (const row of armRows) {
    const values = fields.map((field) => row[field])
    const key = JSON.stringify(values)
    if (!groups.has(key)) groups.set(key, { values, rows: [] })
    groups.get(key).rows.push(row)
  }
  const ordered = [...groups.values()].sort((a, b) => JSON.stringify(a.values).localeCompare(JSON.stringify(b.values)))
  if (ordered.length !== weights.length) {
    fail('got ' + ordered.length + ' strata but ' + weights.length + ' weights')
  }
  const strata = ordered.map((group, index) => {
    let groupSummary
    try {
      groupSummary = summarizeQualityOutcomes(group.rows)
    } catch (error) {
      fail('invalid observation: ' + String((error && error.message) || error))
    }
    if (!groupSummary.baseline || !groupSummary[options.candidateArm]) {
      fail('stratum ' + JSON.stringify(group.values) + ' is missing one of the two arms')
    }
    const key = {}
    fields.forEach((field, position) => { key[field] = group.values[position] })
    // The aggregate needs the full identity even when the caller stratified on
    // fewer fields; the missing ones are only labels, never pooled away.
    return {
      key: {
        modelHash: key.modelHash ?? '*', origin: key.origin ?? '*',
        subagent: typeof key.subagent === 'boolean' ? key.subagent : '*',
        budgetBand: key.budgetBand ?? '*',
      },
      weight: weights[index],
      baseline: groupSummary.baseline,
      candidate: groupSummary[options.candidateArm],
    }
  })
  let stratified
  try {
    stratified = compareQualityStrata({ source, strata, margin: EQUIVALENCE_MARGIN })
  } catch (error) {
    fail('invalid comparison: ' + String((error && error.message) || error))
  }
  process.stdout.write(JSON.stringify({
    contract,
    source,
    experimentId: experimentId || null,
    candidateArm: options.candidateArm,
    strata: stratified.strata,
    overall: stratified.overall,
  }, null, 2) + '\n')
  process.exit(0)
}

let comparison
try {
  comparison = compareQualityArms({
    baseline, candidate, margin: EQUIVALENCE_MARGIN, source,
  })
} catch (error) {
  fail('invalid comparison: ' + String((error && error.message) || error))
}

const report = {
  contract,
  source,
  experimentId: experimentId || null,
  candidateArm: options.candidateArm,
  comparable: comparison.comparable,
  decision: comparison.decision,
  reason: comparison.reason,
  equivalent: comparison.equivalent,
  equivalenceProbability: comparison.equivalenceProbability,
  candidateAccepted: comparison.candidateAccepted,
  baseline: { ...baseline, meanActualRank: comparison.baseline.meanActualRank },
  candidate: { ...candidate, meanActualRank: comparison.candidate.meanActualRank },
}
process.stdout.write(JSON.stringify(report, null, 2) + '\n')