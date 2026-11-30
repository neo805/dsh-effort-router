import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
const fixture = fileURLToPath(new URL('./helpers/turn-auto-gc.fixture.mjs', import.meta.url))

async function runFixture(scenario) {
  const { stdout, stderr } = await execFileAsync(process.execPath, ['--expose-gc', fixture, scenario], {
    windowsHide: true,
  })
  assert.equal(stderr, '', 'the isolated GC fixture must not emit warnings or errors')
  return JSON.parse(stdout)
}

test('NEXT turn-auto GC: an installed agent is collectable after the host drops it', async () => {
  const result = await runFixture('collect')
  assert.equal(result.controlCollected, true, 'the WeakRef probe itself must collect its unregistered control')
  assert.equal(result.installedCollected, true,
    'agent/session/model must not be retained by the wrapper disposal registry')
})

test('NEXT turn-auto GC: dispose restores live wrappers without taking a third-party wrapper ownership', async () => {
  const result = await runFixture('dispose')
  assert.equal(result.ownRestored, true, 'dispose restores the exact native current function when our wrapper is topmost')
  assert.equal(result.thirdPartyPreserved, true, 'dispose must not overwrite a third-party wrapper installed after ours')
})
