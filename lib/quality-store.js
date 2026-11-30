/**
 * Bounded, body-free, local quality observation log (QualityContract-v1).
 *
 * The store is deliberately dumb: upsert a sanitized record by its assignment
 * id, keep the newest `limit`, drop anything past `retentionDays`, persist JSON
 * next to the decision store. It is NOT a research database and it never leaves
 * the machine — the offline report reads the same file the user can delete.
 *
 * Two properties are load-bearing:
 *   - `upsert` — an assignment is opened when the decision is made (the H
 *     window is still open, status censored) and finalized in place later. An
 *     append-only log would grow one row per finalization and double-count.
 *   - tmp+rename — a failed write must leave the previous valid snapshot on
 *     disk; overwriting quality.json directly would destroy the last good copy.
 */
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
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

/** Numeric settings may be given as live getters: limits change while running. */
function numberSetting(value, fallback) {
  const raw = typeof value === 'function' ? value() : value
  const number = Number(raw)
  return Number.isFinite(number) ? number : fallback
}

/**
 * @param {string|object} target file path, or an options object carrying `file`
 * @param {object} [rest] options (ignored when `target` is an options object)
 */
export function createQualityStore(target, rest = {}) {
  const options = typeof target === 'string' ? { ...rest, file: target } : { ...(target || {}) }
  const file = options.file
  if (typeof file !== 'string' || !file) throw new Error('createQualityStore needs a file path')
  const enabled = options.enabled !== false
  const limitOf = () => Math.max(1, Math.round(numberSetting(options.limit, 2000)))
  const retentionOf = () => Math.max(1, numberSetting(options.retentionDays, 14))
  const now = typeof options.now === 'function' ? options.now : Date.now
  const warn = options.warn
  let disposed = false
  let rows = enabled ? readRecords(file, warn) : []
  let dirty = false
  let lastWarning = null

  const report = (message) => {
    if (typeof warn !== 'function' || message === lastWarning) return
    lastWarning = message
    warn(message)
  }

  const prune = () => {
    const cutoff = now() - retentionOf() * DAY_MS
    const kept = rows.filter((row) => Number(row.at) >= cutoff)
    if (kept.length !== rows.length) {
      rows = kept
      dirty = true
    }
    const limit = limitOf()
    if (rows.length > limit) {
      rows = rows.slice(-limit)
      dirty = true
    }
  }

  const insert = (row) => {
    if (!enabled || disposed) return
    const clean = sanitizeQualityRecord(row)
    if (clean.contract === undefined) clean.contract = QUALITY_CONTRACT
    rows = rows.concat([clean]).slice(-limitOf())
    dirty = true
  }

  return {
    file,
    enabled,
    /** Open/finalize one assignment. Same id replaces the row in place. */
    upsert(row) {
      if (!enabled || disposed) return
      let clean
      try {
        clean = sanitizeQualityRecord(row)
      } catch (error) {
        report('[effort-router] could not persist quality observation: '
          + String((error && error.message) || error))
        return
      }
      if (clean.contract === undefined) clean.contract = QUALITY_CONTRACT
      if (clean.id === undefined) {
        insert(clean)
        return
      }
      const index = rows.findIndex((existing) => existing.id === clean.id)
      if (index < 0) rows = rows.concat([clean]).slice(-limitOf())
      else rows[index] = clean
      dirty = true
    },
    /** Append one already-classified observation (bounds + TTL applied on read). */
    record(row) {
      insert(row)
    },
    /** Records that are still inside the retention window, oldest first. */
    list() {
      if (!enabled) return []
      prune()
      return rows.slice()
    },
    /** Persist atomically: write the whole bounded log beside the target, then rename. */
    flush() {
      if (!enabled || disposed) return
      prune()
      if (!dirty) return
      const temp = file + '.tmp'
      try {
        mkdirSync(dirname(file), { recursive: true })
        writeFileSync(temp, JSON.stringify({ version: 1, contract: QUALITY_CONTRACT, records: rows }), 'utf8')
        renameSync(temp, file)
        dirty = false
        lastWarning = null
      } catch (error) {
        // Only the temporary path may be left behind; the durable file must
        // still hold the previous valid snapshot.
        try { rmSync(temp, { recursive: true, force: true }) } catch (_cleanup) { /* best-effort */ }
        report('[effort-router] could not persist quality observations: '
          + String((error && error.message) || error))
      }
    },
    dispose() {
      if (disposed) return
      this.flush()
      disposed = true
    },
  }
}