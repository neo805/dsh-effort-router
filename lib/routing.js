/**
 * dsh-effort-router — integer effort ranks, capability normalization and the
 * second-layer allow-list quantizer (pure; no host imports).
 *
 * Three namespaces are deliberately distinct (0.2.16):
 *
 *   1. policy: four origin classes -> a target integer rank (lib/policy.js);
 *   2. mapping: target rank -> an advertised selector id, constrained by the
 *      global allow-list (this module);
 *   3. wire: selector id -> the adapter's vendor spelling (adapter-owned).
 *
 * Canonical ranks (0.2.20): 0 off/none, then a single 0..6 band. The band is
 * continuous and NAMELESS on the wire side: the adapter's advertised list is a
 * total order, so the i-th of N non-off levels always gets `6*(i+1)/N`. `max`
 * and `ultra` are both rank 6 internally — every vendor's strongest level is
 * the same abstract top — and narrower models simply subdivide the same band.
 * Normal Auto therefore never uses a "7" slot, never aligns by vendor name and
 * never treats an unknown id as `high`.
 */
import { EFFORT_RANK, rankOf, tierForRank } from './policy.js'

export { EFFORT_RANK, rankOf }

/**
 * Normalize an advertised effort-id list into the 0..6 band.
 *
 * The advertised order is the ONLY capability fact we trust (F-05): no model
 * name knowledge base, no vendor vocabulary. `auto` is our sentinel and is
 * never a capability; `off`/`none` are hard rank 0; the remaining N ids divide
 * the band by POSITION, so the i-th (1-based) level is `6*i/N`. A one-level
 * model is therefore top-6 rather than a middle guess, and any N — 3, 6, or 12
 * — stays strictly increasing and exactly addressable at its own rank.
 *
 * @returns {{ items: Array<{id: string, rank: number}>, unknown: string[] }}
 */
export function normalizeEfforts(supported) {
  if (!Array.isArray(supported)) return { items: [], unknown: [] }
  const ids = []
  for (const id of supported) {
    if (typeof id === 'string' && id !== 'auto' && !ids.includes(id)) ids.push(id)
  }
  const unknown = []
  const offIds = []
  const ladder = []
  for (const id of ids) {
    if (Object.hasOwn(EFFORT_RANK, id) && EFFORT_RANK[id] === 0) {
      offIds.push(id)
      continue
    }
    if (!Object.hasOwn(EFFORT_RANK, id)) unknown.push(id)
    ladder.push(id)
  }
  const count = ladder.length
  const items = []
  let position = 0
  for (const id of ids) {
    if (offIds.includes(id)) {
      items.push({ id, rank: 0 })
      continue
    }
    position += 1
    items.push({ id, rank: (6 * position) / count })
  }
  return { items, unknown }
}

/**
 * Choose the final advertised selector id for a target rank.
 *
 * Fallback modes:
 *   - nearest-up (compat): shortest rank distance, ties to the stronger level;
 *   - up: exact or the next higher; at the top, clamp to the highest allowed;
 *   - down: exact or the next lower; at the bottom, clamp to the lowest allowed.
 *
 * `allowedRanks` restricts the FINAL candidates (the global second layer).
 * An empty intersection is reported as unsupported; no level outside the
 * allow-list is ever fabricated.
 *
 * @returns {{ effort: string|undefined, rank: number|null, mapping: string,
 *             unknown: string[] }}
 */
export function effortForRank(targetRank, supported, options = {}) {
  const normalized = normalizeEfforts(supported)
  // Ranks are compared EXACTLY. A fractional rank is a real, addressable
  // position between two advertised levels (all-unknown lists interpolate
  // across 1..7), so rounding it here would collapse distinct entries onto the
  // same canonical tier and make some advertised ids unreachable.
  const target = Number(targetRank)
  const wanted = Number.isFinite(target) ? target : 0
  const fallback = ['nearest-up', 'up', 'down'].includes(options.fallback)
    ? options.fallback
    : 'nearest-up'
  const allowed = options.allowedRanks === null || options.allowedRanks === undefined
    ? null
    : new Set(options.allowedRanks)
  // Legacy `allowMax:false` is a final CEILING on the advertised ladder, not an
  // exact rank set: advertised ranks are positional (6*i/N), so a canonical
  // rank like `4` almost never equals one of them.
  const maxRankInput = options.maxRank
  // typeof, not Number(): Number(null) is 0, which would silently empty the
  // candidate set and strip the effort from every request.
  const maxRank = typeof maxRankInput === 'number' && Number.isFinite(maxRankInput) ? maxRankInput : null
  // FR-016: a positive target can never resolve to off/none, however many
  // levels the model subdivides the band into. Only an explicit target of 0
  // (manual mapping) is allowed to reach the off rung.
  const candidates = normalized.items.filter((item) => (allowed === null || allowed.has(item.rank))
    && (maxRank === null || item.rank <= maxRank + 1e-9)
    && (wanted > 0 ? item.rank > 0 : true))
  if (candidates.length === 0) {
    return { effort: undefined, rank: null, mapping: 'unsupported', unknown: normalized.unknown }
  }

  const canonical = tierForRank(wanted)
  const exact = candidates.find((item) => item.rank === wanted && item.id === canonical)
    || candidates.find((item) => item.rank === wanted)
  if (exact) {
    return { effort: exact.id, rank: exact.rank, mapping: 'exact', unknown: normalized.unknown }
  }

  if (fallback === 'up') {
    const higher = candidates.filter((item) => item.rank >= wanted)
    if (higher.length > 0) {
      higher.sort((a, b) => a.rank - b.rank)
      return { effort: higher[0].id, rank: higher[0].rank, mapping: 'up', unknown: normalized.unknown }
    }
    const highest = candidates.reduce((best, item) => (item.rank > best.rank ? item : best), candidates[0])
    return { effort: highest.id, rank: highest.rank, mapping: 'up-clamped', unknown: normalized.unknown }
  }

  if (fallback === 'down') {
    const lower = candidates.filter((item) => item.rank <= wanted)
    if (lower.length > 0) {
      lower.sort((a, b) => b.rank - a.rank)
      return { effort: lower[0].id, rank: lower[0].rank, mapping: 'down', unknown: normalized.unknown }
    }
    const lowest = candidates.reduce((best, item) => (item.rank < best.rank ? item : best), candidates[0])
    return { effort: lowest.id, rank: lowest.rank, mapping: 'down-clamped', unknown: normalized.unknown }
  }

  let best = candidates[0]
  let distance = Math.abs(best.rank - wanted)
  for (const item of candidates.slice(1)) {
    const nextDistance = Math.abs(item.rank - wanted)
    if (nextDistance < distance || (nextDistance === distance && item.rank > best.rank)) {
      best = item
      distance = nextDistance
    }
  }
  return { effort: best.id, rank: best.rank, mapping: 'nearest-up', unknown: normalized.unknown }
}

/**
 * Compatibility mapper used by fixed default/subagent paths and exported as
 * the public routing API. It is rank 3 (medium) on the new ladder and keeps
 * nearest-up fallback; normal Auto uses effortForRank with the allow-list.
 */
export function mapEffort(tier, supported) {
  if (!Array.isArray(supported) || supported.length === 0) return undefined
  if (tier === 'auto') return undefined
  const selected = effortForRank(rankOf(tier), supported, { fallback: 'nearest-up' })
  return selected.effort
}

/** Context occupancy ratio (0-1), or null when the projection has no denominator. */
export function contextPressureRatio(state) {
  if (!state || typeof state !== 'object') return null
  const window = state.contextWindow
  const used = state.pressureTokens !== undefined ? state.pressureTokens : state.surfaceTokens
  if (!Number.isFinite(window) || window <= 0 || !Number.isFinite(used)) return null
  return used / window
}

/** Session token total from the core `tokenUsage` projection. */
export function sessionTokensOf(state) {
  const totals = state && state.totals
  if (!totals || typeof totals !== 'object') return 0
  let sum = 0
  // dsh-token-meter's tokenUsage stateVersion 2 totals schema (strict):
  // uncachedInputTokens + outputTokens + cacheReadTokens + cacheWriteTokens.
  // There is no `input`/`cacheRead`/`reasoning` key in the projection; reading
  // those legacy names silently made every session total 0.
  for (const key of ['uncachedInputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens']) {
    if (Number.isFinite(totals[key])) sum += totals[key]
  }
  return sum
}