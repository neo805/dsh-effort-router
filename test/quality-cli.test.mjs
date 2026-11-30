import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const cli = fileURLToPath(new URL('../scripts/quality-report.mjs', import.meta.url))

function runReport(rows, args = [], metadata = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'er-quality-cli-'))
  const input = join(dir, 'observations.json')
  writeFileSync(input, JSON.stringify({
    source: 'prospective', contract: 'QualityContract-v1', ...metadata, records: rows,
  }))
  return spawnSync(process.execPath, [cli, input, ...args], { encoding: 'utf8' })
}

const row = (arm, status = 'clean', extra = {}) => ({
  contract: 'QualityContract-v1', arm, status, actualRank: arm === 'baseline' ? 4 : 3,
  toolCalls: status === 'censored' ? 0 : 1, toolErrors: status === 'error' ? 1 : 0,
  severeFailures: 0, hardViolations: 0, ...extra,
})

test('QualityContract-v1 CLI emits deterministic JSON and marks replay as non-counterfactual', () => {
  const prospective = runReport([row('baseline'), row('candidate')])
  assert.equal(prospective.status, 0, prospective.stderr)
  const report = JSON.parse(prospective.stdout)
  assert.equal(report.contract, 'QualityContract-v1')
  assert.equal(report.baseline.assignments, 1)
  assert.equal(report.candidate.assignments, 1)

  const replay = runReport([row('baseline'), row('candidate')], [], { source: 'replay' })
  assert.equal(replay.status, 0, replay.stderr)
  assert.equal(JSON.parse(replay.stdout).reason, 'no-counterfactual')
})

test('QualityContract-v1 CLI fails loudly on non-finite data instead of printing a successful report', () => {
  const result = runReport([row('baseline'), { ...row('candidate'), actualRank: 'not-a-number' }])
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /finite|number|invalid/i)
  assert.equal(result.stdout.trim(), '')
})

test('NEXT quality CLI: arbitrary advertised candidate ids and explicit experiment isolation work', () => {
  const rows = [
    row('baseline', 'clean', { experimentId: 'exp-a' }),
    row('tool16k', 'clean', { experimentId: 'exp-a' }),
    row('baseline', 'error', { experimentId: 'exp-b' }),
    row('tool16k', 'error', { experimentId: 'exp-b' }),
  ]
  const ambiguous = runReport(rows, ['--candidate-arm', 'tool16k'])
  assert.notEqual(ambiguous.status, 0)
  assert.match(ambiguous.stderr, /experiment/i)
  assert.equal(ambiguous.stdout.trim(), '')

  const selected = runReport(rows, ['--candidate-arm', 'tool16k', '--experiment-id', 'exp-a'])
  assert.equal(selected.status, 0, selected.stderr)
  const report = JSON.parse(selected.stdout)
  assert.equal(report.experimentId, 'exp-a')
  assert.equal(report.candidateArm, 'tool16k')
  assert.equal(report.baseline.assignments, 1)
  assert.equal(report.candidate.assignments, 1)
  assert.equal(report.baseline.errors, 0)
})

test('NEXT quality CLI: shadow and all-censored inputs never claim prospective comparability', () => {
  for (const result of [
    runReport([row('baseline'), row('candidate')], [], { source: 'shadow' }),
    runReport([row('baseline', 'censored'), row('candidate', 'censored')]),
  ]) {
    assert.equal(result.status, 0, result.stderr)
    const report = JSON.parse(result.stdout)
    assert.equal(report.comparable, false)
    assert.equal(report.decision, 'baseline')
    assert.equal(report.reason, 'no-counterfactual')
  }
})

test('NEXT quality CLI: unknown evidence source or contract is an error, not an implicit prospective v1 report', () => {
  for (const metadata of [{ source: 'mystery' }, { contract: 'QualityContract-v2' }]) {
    const result = runReport([row('baseline'), row('candidate')], [], metadata)
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /source|contract|unsupported|invalid/i)
    assert.equal(result.stdout.trim(), '')
  }
})

test('NEXT quality CLI: requested preregistered strata produce per-stratum comparisons and weighted overall rates', () => {
  const rows = []
  for (const modelHash of ['model-a', 'model-b']) {
    for (const arm of ['baseline', 'tool16k']) {
      rows.push(row(arm, 'clean', {
        experimentId: 'exp-a', modelHash, origin: 'root', subagent: false, budgetBand: 'standard',
      }))
    }
  }
  const result = runReport(rows, [
    '--candidate-arm', 'tool16k', '--experiment-id', 'exp-a',
    '--strata', 'modelHash,origin,subagent,budgetBand', '--weights', '0.5,0.5',
  ])
  assert.equal(result.status, 0, result.stderr)
  const report = JSON.parse(result.stdout)
  assert.equal(report.strata.length, 2)
  assert.deepEqual(report.strata.map((row) => row.weight), [0.5, 0.5])
  assert.equal(report.overall.baselineErrorRate, 0)
  assert.equal(report.overall.candidateErrorRate, 0)
  assert.equal(report.overall.decision, 'baseline', 'one clean outcome per arm cannot prove equivalence')
})
