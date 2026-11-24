import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const cli = fileURLToPath(new URL('../scripts/quality-report.mjs', import.meta.url))

function runReport(rows) {
  const dir = mkdtempSync(join(tmpdir(), 'er-quality-cli-'))
  const input = join(dir, 'observations.json')
  writeFileSync(input, JSON.stringify({ source: 'prospective', contract: 'QualityContract-v1', records: rows }))
  return spawnSync(process.execPath, [cli, input], { encoding: 'utf8' })
}

const row = (arm, status = 'clean') => ({
  contract: 'QualityContract-v1', arm, status, actualRank: arm === 'baseline' ? 4 : 3,
  toolCalls: status === 'censored' ? 0 : 1, toolErrors: status === 'error' ? 1 : 0,
  severeFailures: 0, hardViolations: 0,
})

test('QualityContract-v1 CLI emits deterministic JSON and marks replay as non-counterfactual', () => {
  const prospective = runReport([row('baseline'), row('candidate')])
  assert.equal(prospective.status, 0, prospective.stderr)
  const report = JSON.parse(prospective.stdout)
  assert.equal(report.contract, 'QualityContract-v1')
  assert.equal(report.baseline.assignments, 1)
  assert.equal(report.candidate.assignments, 1)

  const dir = mkdtempSync(join(tmpdir(), 'er-quality-replay-'))
  const input = join(dir, 'replay.json')
  writeFileSync(input, JSON.stringify({ source: 'replay', records: [row('baseline'), row('candidate')] }))
  const replay = spawnSync(process.execPath, [cli, input], { encoding: 'utf8' })
  assert.equal(replay.status, 0, replay.stderr)
  assert.equal(JSON.parse(replay.stdout).reason, 'no-counterfactual')
})

test('QualityContract-v1 CLI fails loudly on non-finite data instead of printing a successful report', () => {
  const result = runReport([row('baseline'), { ...row('candidate'), actualRank: 'not-a-number' }])
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /finite|number|invalid/i)
  assert.equal(result.stdout.trim(), '')
})
