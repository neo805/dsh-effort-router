#!/usr/bin/env node
/**
 * Validate a real packed tarball listing against the manifest contract.
 *
 *   PACK_LIST=contents.txt node scripts/check-pack.mjs
 *   node scripts/check-pack.mjs contents.txt
 *
 * `contents.txt` is the output of `tar -tzf <tarball>`. The required set is
 * derived from package.json (exports + files[]) and the transitive runtime
 * import graph — see scripts/lib/pack-contract.mjs — so a module added to the
 * graph is checked without editing a list here.
 */
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { missingPackEntries, requiredPackEntries } from './lib/pack-contract.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const listing = process.argv[2] || process.env.PACK_LIST
if (!listing) {
  process.stderr.write('[check-pack] missing tarball listing: pass a path or set PACK_LIST\n')
  process.exit(1)
}

let text
try {
  text = readFileSync(listing, 'utf8')
} catch (error) {
  process.stderr.write('[check-pack] cannot read ' + listing + ': ' + String((error && error.message) || error) + '\n')
  process.exit(1)
}

const entries = new Set(text.split(/\r?\n/).filter(Boolean))
const required = requiredPackEntries(root)
const missing = missingPackEntries(root, entries)
if (missing.length > 0) {
  process.stderr.write('::error::tarball is missing ' + missing.join(', ') + '\n')
  process.exit(1)
}
process.stdout.write('[check-pack] packed artifact: ' + entries.size + ' entries, all '
  + required.length + ' manifest and graph files present\n')