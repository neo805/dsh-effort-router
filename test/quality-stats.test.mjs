import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  EQUIVALENCE_MARGIN,
  compareQualityArms,
  inEquivalenceRegion,
  summarizeQualityOutcomes,
} from '../scripts/lib/quality-stats.mjs'

const arm = (trials, errors, actualRank, extra = {}) => ({
  assignments: trials,
  trials,
  errors,
  actualRankSum: trials * actualRank,
  intensityCount: trials,
  severeFailures: 0,
  hardViolations: 0,
  ...extra,
})

test('QualityContract-v1 equivalence is a strict five-percentage-point open interval', () => {
  assert.equal(EQUIVALENCE_MARGIN, 0.05)
  assert.equal(inEquivalenceRegion(0), true)
  assert.equal(inEquivalenceRegion(0.049999), true)
  assert.equal(inEquivalenceRegion(-0.049999), true)
  assert.equal(inEquivalenceRegion(0.05), false)
  assert.equal(inEquivalenceRegion(-0.05), false)
  assert.equal(inEquivalenceRegion(0.050001), false)
  assert.equal(inEquivalenceRegion(NaN), false)
})

test('QualityContract-v1 summarizes prospective binary outcomes without counting censored as success', () => {
  const rows = [
    { arm: 'baseline', status: 'clean', actualRank: 4, toolCalls: 1, toolErrors: 0 },
    { arm: 'baseline', status: 'error', actualRank: 4, toolCalls: 2, toolErrors: 1 },
    { arm: 'baseline', status: 'censored', actualRank: 4, toolCalls: 0, toolErrors: 0 },
    { arm: 'candidate', status: 'clean', actualRank: 3, toolCalls: 1, toolErrors: 0 },
    { arm: 'candidate', status: 'clean', actualRank: 3, toolCalls: 1, toolErrors: 0 },
  ]
  const summary = summarizeQualityOutcomes(rows)
  assert.equal(summary.baseline.assignments, 3)
  assert.equal(summary.baseline.trials, 2)
  assert.equal(summary.baseline.errors, 1)
  assert.equal(summary.baseline.intensityCount, 3)
  assert.equal(summary.baseline.actualRankSum, 12)
  assert.equal(summary.candidate.trials, 2)
  assert.equal(summary.candidate.errors, 0)
  assert.equal(summary.candidate.actualRankSum, 6)
  assert.throws(() => summarizeQualityOutcomes([{ arm: 'baseline', status: 'error', actualRank: NaN }]))
})

test('QualityContract-v1 equal ordinary error rates prefer lower ACTUAL advertised intensity', () => {
  const result = compareQualityArms({
    baseline: arm(2000, 400, 4),
    candidate: arm(2000, 400, 3),
  })
  assert.equal(result.equivalent, true)
  assert.ok(result.equivalenceProbability >= 0.95)
  assert.equal(result.decision, 'candidate')
  assert.equal(result.reason, 'equivalent-lower-intensity')
  assert.equal(result.baseline.meanActualRank, 4)
  assert.equal(result.candidate.meanActualRank, 3)
})

test('QualityContract-v1 small samples do not fake equivalence; quality remains lexicographic', () => {
  const small = compareQualityArms({
    baseline: arm(10, 2, 4), candidate: arm(10, 2, 2),
  })
  assert.equal(small.equivalent, false)
  assert.equal(small.decision, 'baseline')
  assert.equal(small.reason, 'inconclusive')

  const better = compareQualityArms({
    baseline: arm(2000, 400, 3), candidate: arm(2000, 0, 4),
  })
  assert.equal(better.equivalent, false)
  assert.equal(better.decision, 'baseline',
    'ordinary-error equivalence is a gate: even a much lower error rate cannot skip it')
  assert.equal(better.candidateAccepted, false)

  const worse = compareQualityArms({
    baseline: arm(2000, 0, 4), candidate: arm(2000, 400, 2),
  })
  assert.equal(worse.decision, 'baseline')
  assert.equal(worse.reason, 'higher-error')
})

test('QualityContract-v1 severe failures and hard violations veto ordinary-error gains', () => {
  for (const guard of ['severeFailures', 'hardViolations']) {
    const result = compareQualityArms({
      baseline: arm(100, 10, 3),
      candidate: arm(100, 0, 2, { [guard]: 1 }),
    })
    assert.equal(result.decision, 'baseline')
    assert.equal(result.reason, 'safety-veto')
    assert.equal(result.candidateAccepted, false)
  }
})

test('QualityContract-v1 historical replay is explicitly not counterfactual evidence', () => {
  const result = compareQualityArms({
    baseline: arm(2000, 400, 4), candidate: arm(2000, 400, 3), source: 'replay',
  })
  assert.equal(result.comparable, false)
  assert.equal(result.decision, 'baseline')
  assert.equal(result.reason, 'no-counterfactual')
})

test('QualityContract-v1 comparator rejects missing arms and non-finite data', () => {
  assert.throws(() => compareQualityArms({ baseline: arm(10, 1, 4) }))
  assert.throws(() => compareQualityArms({
    baseline: arm(10, 1, 4), candidate: arm(10, 1, 3), margin: 0,
  }))
  assert.throws(() => compareQualityArms({
    baseline: arm(10, 1, 4), candidate: arm(10, NaN, 3),
  }))
})

test('NEXT quality evidence: replay, shadow, and a fully censored experiment are not counterfactual evidence', () => {
  for (const source of ['replay', 'shadow']) {
    const result = compareQualityArms({
      baseline: arm(2000, 400, 4), candidate: arm(2000, 400, 3), source,
    })
    assert.equal(result.comparable, false, source)
    assert.equal(result.decision, 'baseline', source)
    assert.equal(result.reason, 'no-counterfactual', source)
  }
  const censored = compareQualityArms({
    baseline: arm(0, 0, 4, { assignments: 3, intensityCount: 3 }),
    candidate: arm(0, 0, 3, { assignments: 3, intensityCount: 3 }),
    source: 'prospective',
  })
  assert.equal(censored.comparable, false)
  assert.equal(censored.decision, 'baseline')
  assert.equal(censored.reason, 'no-counterfactual')
})

test('NEXT quality schema: severe and hard outcomes count once, never as status plus counter', () => {
  const summary = summarizeQualityOutcomes([
    { arm: 'baseline', status: 'severe', actualRank: 4, toolCalls: 1, toolErrors: 1, severeFailures: 1, hardViolations: 0 },
    { arm: 'baseline', status: 'hard-violation', actualRank: 4, toolCalls: 1, toolErrors: 1, severeFailures: 0, hardViolations: 1 },
  ])
  assert.equal(summary.baseline.severeFailures, 1)
  assert.equal(summary.baseline.hardViolations, 1)
})

test('NEXT quality schema: malformed or non-finite outcomes fail closed', () => {
  const valid = { arm: 'baseline', status: 'clean', actualRank: 4, toolCalls: 1, toolErrors: 0, severeFailures: 0, hardViolations: 0 }
  const invalidRows = [
    { ...valid, status: 'unknown' },
    { ...valid, toolCalls: 'Infinity' },
    { ...valid, toolErrors: 'NaN' },
    { ...valid, toolCalls: 1.5 },
    { ...valid, toolErrors: -1 },
    { ...valid, toolCalls: 0, toolErrors: 1 },
    { ...valid, status: 'censored', toolCalls: 0, severeFailures: 1 },
    { ...valid, status: 'clean', severeFailures: 1 },
  ]
  for (const row of invalidRows) {
    assert.throws(() => summarizeQualityOutcomes([row]), JSON.stringify(row))
  }
})
