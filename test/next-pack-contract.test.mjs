import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { missingPackEntries, requiredPackEntries } from '../scripts/lib/pack-contract.mjs'

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'er-pack-contract-'))
  mkdirSync(join(root, 'lib'), { recursive: true })
  writeFileSync(join(root, 'package.json'), JSON.stringify({
    exports: {
      '.': './lib/index.js',
      './client': './lib/client.js',
      './policy': './lib/policy.js',
      './routing': './lib/routing.js',
    },
    files: ['lib/', 'cordis.patch.yml', 'README.md'],
  }))
  writeFileSync(join(root, 'lib', 'index.js'), "import './host.js'\nexport const lazy = () => import('./lazy.js')\n")
  writeFileSync(join(root, 'lib', 'host.js'), "export { decideEffort } from './policy.js'\n")
  for (const name of ['client.js', 'policy.js', 'routing.js', 'lazy.js']) writeFileSync(join(root, 'lib', name), '')
  writeFileSync(join(root, 'cordis.patch.yml'), '')
  writeFileSync(join(root, 'README.md'), '')
  return root
}

test('NEXT pack contract derives public subpaths and the transitive host runtime import graph', () => {
  const required = requiredPackEntries(fixture())
  for (const entry of [
    'package/lib/index.js', 'package/lib/client.js', 'package/lib/policy.js',
    'package/lib/routing.js', 'package/lib/host.js', 'package/lib/lazy.js',
    'package/cordis.patch.yml', 'package/README.md',
  ]) {
    assert.ok(required.includes(entry), entry)
  }
})

test('NEXT pack contract reports omitted public and transitive runtime files instead of printing a false success', () => {
  const root = fixture()
  const entries = requiredPackEntries(root).filter((entry) => ![
    'package/lib/policy.js', 'package/lib/lazy.js', 'package/README.md',
  ].includes(entry))
  assert.deepEqual(missingPackEntries(root, entries), [
    'package/README.md', 'package/lib/lazy.js', 'package/lib/policy.js',
  ])
})
