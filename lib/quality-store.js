/**
 * Bounded, body-free, local quality observation log (QualityContract-v1).
 *
 * The store is deliberately dumb: append a sanitized record, keep the newest
 * `limit`, drop anything past `retentionDays`, persist JSON next to the
 * decision store. It is NOT a research database and it never leaves the
 * machine — the offline report reads the same file the user can delete.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { QUALITY_CONTRACT, sanitizeQualityRecord } from './quality.js'

const DAY_MS = 24 * 60 * 60 * 1000

function readRecords(file, warn) {
  let text
  try {
    text = readFileSync(file, 'utf8')
  } catch (_missing) {
    return []
  }
  try {
    const parsed = JSON.parse(text)
    const rows = parsed && Array.isArray(parsed.records) ? parsed.records : []
    const out = []
    for (const row of rows) {
      try {
        out.push(sanitizeQualityRecord(row))
      } catch (_corrupt) {
        // A single unreadable row must not poison the whole log.
        if (typeof warn === 'function') warn('[effort-router] dropped an unreadable quality record')
      }
    }
    return out
  } catch (_invalid) {
    if (typeof warn === 'function') warn('[effort-router] quality log is not valid JSON; starting empty')
    return []
  }
}

export function createQualityStore(file, options = {}) {
  const enabled = options.enabled !== false
  const limit = Math.max(1, Math.round(Number(options.limit) || 2000))
  const retentionDays = Math.max(1, Number(options.retentionDays) || 14)
  const now = typeof options.now === 'function' ? options.now : Date.now
  const warn = options.warn
  let disposed = false
  let rows = enabled ? readRecords(file, warn) : []
  let dirty = false

  const prune = () => {
    const cutoff = now() - retentionDays * DAY_MS
    const kept = rows.filter((row) => Number(row.at) >= cutoff)
    if (kept.length !== rows.length) {
      rows = kept
      dirty = true
    }
  }

  return {
    file,
    enabled,
    /** Append one already-classified observation (bounds + TTL applied on read). */
    record(row) {
      if (!enabled || disposed) return
      const clean = sanitizeQualityRecord(row)
      if (clean.contract === undefined) clean.contract = QUALITY_CONTRACT
      rows = rows.concat([clean]).slice(-limit)
      dirty = true
    },
    /** Records that are still inside the retention window, oldest first. */
    list() {
      if (!enabled) return []
      prune()
      return rows.slice()
    },
    /** Persist atomically-enough for a local file: write the whole bounded log. */
    flush() {
      if (!enabled) return
      prune()
      if (!dirty) return
      try {
        mkdirSync(dirname(file), { recursive: true })
        writeFileSync(file, JSON.stringify({ version: 1, contract: QUALITY_CONTRACT, records: rows }), 'utf8')
        dirty = false
      } catch (error) {
        if (typeof warn === 'function') {
          warn('[effort-router] could not persist quality observations: ' + String((error && error.message) || error))
        }
      }
    },
    dispose() {
      if (disposed) return
      disposed = true
      this.flush()
    },
  }
}