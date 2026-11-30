import { test } from 'node:test'
import assert from 'node:assert/strict'
import { compareQualityStrata } from '../scripts/lib/quality-stats.mjs'

const arm = (trials, errors, actualRank, extra = {}) => ({
  assignments: trials,
  trials,
  errors,
  actualRankSum: trials * actualRank,
  intensityCount: trials,
  toolCalls: trials,
  toolErrors: errors,
  severeFailures: 0,
  hardViolations: 0,
  ...extra,
})

const key = (modelHash) => ({
  modelHash,
  origin: 'root',
  subagent: false,
  budgetBand: 'standard',
})

test('NEXT quality strata: preregistered weights aggregate rates and actual intensity without pooling Bernoulli counts', () => {
  const result = compareQualityStrata({
    source: 'prospective',
    strata: [
      { key: key('model-a'), weight: 0.25, baseline: arm(2000, 400, 4), candidate: arm(2000, 400, 3) },
      { key: key('model-b'), weight: 0.75, baseline: arm(2000, 400, 2), candidate: arm(2000, 400, 1) },
    ],
  })
  assert.equal(result.strata.length, 2)
  assert.deepEqual(result.strata.map((row) => row.key.modelHash), ['model-a', 'model-b'])
  assert.ok(result.strata.every((row) => row.comparison.decision === 'candidate'))
  assert.equal(result.overall.baselineErrorRate, 0.2)
  assert.equal(result.overall.candidateErrorRate, 0.2)
  assert.equal(result.overall.baselineMeanActualRank, 2.5)
  assert.equal(result.overall.candidateMeanActualRank, 1.5)
  assert.equal(result.overall.decision, 'candidate')
  assert.equal(Object.hasOwn(result.overall, 'errors'), false,
    'weighted rates must not be converted into fictitious pooled Bernoulli counts')
})

test('NEXT quality strata: one inconclusive or unsafe stratum keeps the overall baseline', () => {
  const inconclusive = compareQualityStrata({
    source: 'prospective',
    strata: [
      { key: key('model-a'), weight: 0.5, baseline: arm(2000, 400, 4), candidate: arm(2000, 400, 3) },
      { key: key('model-b'), weight: 0.5, baseline: arm(10, 2, 4), candidate: arm(10, 2, 3) },
    ],
  })
  assert.equal(inconclusive.overall.decision, 'baseline')
  assert.equal(inconclusive.overall.reason, 'inconclusive')

  const unsafe = compareQualityStrata({
    source: 'prospective',
    strata: [
      { key: key('model-a'), weight: 0.5, baseline: arm(2000, 400, 4), candidate: arm(2000, 400, 3) },
      { key: key('model-b'), weight: 0.5, baseline: arm(2000, 400, 4), candidate: arm(2000, 0, 3, { severeFailures: 1 }) },
    ],
  })
  assert.equal(unsafe.overall.decision, 'baseline')
  assert.equal(unsafe.overall.reason, 'safety-veto')
})

test('NEXT quality strata: missing identities and invalid preregistered weights fail closed', () => {
  const valid = { key: key('model-a'), weight: 1, baseline: arm(10, 2, 4), candidate: arm(10, 2, 3) }
  assert.throws(() => compareQualityStrata({ strata: [{ ...valid, key: { origin: 'root' } }] }), /modelHash|strata|identity/i)
  assert.throws(() => compareQualityStrata({ strata: [{ ...valid, weight: 0 }] }), /weight/i)
  assert.throws(() => compareQualityStrata({ strata: [{ ...valid, weight: Number.NaN }] }), /weight|finite/i)
  assert.throws(() => compareQualityStrata({
    strata: [
      { ...valid, weight: 0.25 },
      { ...valid, key: key('model-b'), weight: 0.25 },
    ],
  }), /weight|sum/i)
})
