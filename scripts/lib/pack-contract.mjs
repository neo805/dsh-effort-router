/**
 * Pack contract: what MUST be inside the published tarball.
 *
 * `npm pack` drops anything the caller forgot to list, and a working-tree
 * existence check cannot see that: the file is right there on disk while the
 * tarball silently omits it. The only reliable source of truth is
 *
 *   1. the manifest itself — every `exports` target (a public subpath is a
 *      promise) and every `files[]` entry (a directory expands to its files),
 *   2. the transitive runtime import graph reachable from those entry points,
 *      so a newly added internal module is covered the moment it is imported
 *      instead of when someone remembers to edit a hard-coded list.
 *
 * Paths are returned in tarball form ("package/lib/index.js"), which is what
 * `tar -tzf` prints and therefore what the CI gate compares against.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, normalize, relative, sep } from 'node:path'

const IMPORT_PATTERNS = [
  /\bfrom\s*['"]([^'"]+)['"]/g,
  /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  /\bimport\s+['"]([^'"]+)['"]/g,
  /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
]

const toPosix = (value) => value.split(sep).join('/')

function readManifest(root) {
  const file = join(root, 'package.json')
  const raw = readFileSync(file, 'utf8')
  return JSON.parse(raw)
}

function exportTargets(manifest) {
  const targets = []
  const push = (value) => {
    if (typeof value === 'string') targets.push(value)
    else if (value && typeof value === 'object') {
      for (const nested of Object.values(value)) push(nested)
    }
  }
  if (manifest && manifest.exports !== undefined) push(manifest.exports)
  return targets
}

function localSpecifiers(source) {
  const found = []
  for (const pattern of IMPORT_PATTERNS) {
    pattern.lastIndex = 0
    let match
    while ((match = pattern.exec(source)) !== null) {
      const spec = match[1]
      if (typeof spec === 'string' && (spec.startsWith('./') || spec.startsWith('../'))) found.push(spec)
    }
  }
  return found
}

function resolveRelative(root, fromFile, spec) {
  const base = normalize(join(dirname(fromFile), spec))
  const candidates = [base, base + '.js', base + '.mjs', base + '.cjs', base + '.json', join(base, 'index.js')]
  for (const candidate of candidates) {
    try {
      if (existsSync(candidate) && statSync(candidate).isFile()) return candidate
    } catch (_unreadable) { /* a vanished file is simply not required */ }
  }
  return null
}

function walkFiles(root, directory, out) {
  let entries
  try {
    entries = readdirSync(directory, { withFileTypes: true })
  } catch (_unreadable) {
    return
  }
  for (const entry of entries) {
    const full = join(directory, entry.name)
    if (entry.isDirectory()) walkFiles(root, full, out)
    else if (entry.isFile()) out.add(toPosix(relative(root, full)))
  }
}

/** Every tarball entry the manifest and its runtime graph promise. */
export function requiredPackEntries(root) {
  const manifest = readManifest(root)
  const required = new Set()

  for (const target of exportTargets(manifest)) {
    const relativePath = normalize(target.replace(/^\.\//, ''))
    const file = join(root, relativePath)
    try {
      if (existsSync(file) && statSync(file).isFile()) required.add(toPosix(relativePath))
    } catch (_unreadable) { /* an unreadable export target cannot be required */ }
  }

  const fileEntries = Array.isArray(manifest.files) ? manifest.files : []
  for (const entry of fileEntries) {
    if (typeof entry !== 'string' || entry === '') continue
    const relativePath = normalize(entry.replace(/^\.\//, '').replace(/\/$/, ''))
    const full = join(root, relativePath)
    try {
      if (!existsSync(full)) continue
      if (statSync(full).isDirectory()) walkFiles(root, full, required)
      else required.add(toPosix(relativePath))
    } catch (_unreadable) { /* ignore */ }
  }

  // Transitive graph, seeded from everything already required.
  const visited = new Set()
  const queue = []
  for (const entry of required) {
    if (/\.(?:js|mjs|cjs)$/.test(entry)) queue.push(entry)
  }
  while (queue.length > 0) {
    const entry = queue.shift()
    if (visited.has(entry)) continue
    visited.add(entry)
    const absolute = join(root, entry)
    let source
    try {
      source = readFileSync(absolute, 'utf8')
    } catch (_unreadable) {
      continue
    }
    for (const spec of localSpecifiers(source)) {
      const resolved = resolveRelative(root, absolute, spec)
      if (!resolved) continue
      const packedPath = toPosix(relative(root, resolved))
      if (required.has(packedPath)) continue
      required.add(packedPath)
      if (/\.(?:js|mjs|cjs)$/.test(packedPath)) queue.push(packedPath)
    }
  }

  // npm always nests the payload under "package/"; that prefix is what
  // `tar -tzf` prints, so the contract speaks the same dialect.
  return [...required].map((entry) => 'package/' + entry).sort()
}

/** Required entries absent from a real `tar -tzf` listing (sorted). */
export function missingPackEntries(root, entries) {
  const present = entries instanceof Set ? entries : new Set(entries || [])
  const missing = []
  for (const entry of requiredPackEntries(root)) {
    if (!present.has(entry)) missing.push(entry)
  }
  return missing.sort()
}