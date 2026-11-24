#!/usr/bin/env node
/**
 * Offline quality report for QualityContract-v1 observations.
 *
 *   node scripts/quality-report.mjs <observations.json>
 *
 * The input is the bounded, body-free log the plugin can write (or an export of
 * several of them): `{ source, contract, records }`. Output is deterministic
 * JSON on stdout. Nothing here runs in the plugin process, and a historical
 * replay is always reported as non-counterfactual evidence.
 */
import { readFileSync } from 'node:fs'
import { QUALITY_CONTRACT } from '../lib/quality.js'
import {
  EQUIVALENCE_MARGIN, compareQualityArms, summarizeQualityOutcomes,
} from './lib/quality-stats.mjs'

function fail(message) {
  process.stderr.write('[quality-report] ' + message + '\n')
  process.exit(1)
}

const file = process.argv[2]
if (!file) fail('missing input file: node scripts/quality-report.mjs <observations.json>')

let payload
try {
  payload = JSON.parse(readFileSync(file, 'utf8'))
} catch (error) {
  fail('invalid JSON input: ' + String((error && error.message) || error))
}

const records = payload && Array.isArray(payload.records) ? payload.records : null
if (!records) fail('invalid input: records must be an array')
const source = payload.source === 'replay' ? 'replay' : 'prospective'

let summary
try {
  summary = summarizeQualityOutcomes(records)
} catch (error) {
  fail('invalid observation: ' + String((error && error.message) || error))
}

const baseline = summary.baseline
const candidate = summary.candidate
if (!baseline || !candidate) {
  fail('invalid input: both a baseline and a candidate arm are required')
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
  contract: payload.contract || QUALITY_CONTRACT,
  source,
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