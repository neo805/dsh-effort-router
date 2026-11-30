/**
 * dsh-effort-router — per-agent signal collection for the drift engine
 * (import-free; services injected).
 *
 * Adapted from @neptune810/dsh-model-router v0.14.0 lib/index.js (MIT,
 * Copyright Neptune810) — the half of its host side that reads the session.
 * 0.2.8 re-architected it around the drift channels:
 *
 *   - CHANNEL ④ ORIGIN: a claimed user message opens a task and classifies
 *     ONCE (policy.classifyStep on the brief alone — todo text is no longer
 *     evidence, it is only a rearrangement of that brief). Interjections
 *     and question answers are user messages too, so they open a task as
 *     well — UNLESS they land inside the previous task's warm-up window
 *     (default 3 steps), in which case the STRONGER origin wins and the
 *     warm-up restarts. Tasks also open synthetically when the projection
 *     shows a plain user text the claim stream never announced (resumed
 *     windows, hosts that do not emit claimed for interjections).
 *   - CHANNEL ① SHORT window (default 6 tool batches, decay-weighted):
 *     tool errors and identical-argument repeats fold out of
 *     deriveMessages() behind a watermark into sealed step buckets; the
 *     per-bucket weight comes from cfg.errorDecay (newest first). Event
 *     bumps, each +1 while inside the window and firing once per step no
 *     matter how many landed: a todo completion (status transition in the
 *     todos projection), a subagent/workflow RETURN (0.2.9 — a sealed
 *     bucket whose calls included subagent/subagent_fork/workflow, and
 *     since 0.2.1 the runtime settlement notice `source.kind ===
 *     'subagent-settled'` / 'agent-message' — the parent must now integrate
 *     the result), and a compaction CHECKPOINT
 *     (0.2.9 — the working map was just lossy-replaced: peak fidelity
 *     risk). A task that ended on an unresolved error carries +1 into the
 *     next task's window.
 *   - CHANNEL ② LONG window (default 32 tool batches): brief tokens and
 *     tool-result tokens summed as gzip-discounted EFFECTIVE tokens
 *     (repetition is not information; see lib/compress.js). The long
 *     window spans task boundaries — context pressure does not reset when
 *     the user sends a new command.
 *   - CHANNEL ③ REAL-TIME: frugal signals from the projections
 *     (contextPressure, tokenUsage) and the session header
 *     (delegationDepth).
 *
 * Two hard-won design rules (see the dsh-thinking-levels postmortem):
 *   1. NEVER read `session.events` — that property does not exist on DSH 0.2
 *      Sessions; reading it degrades every schedule to the empty-sample branch
 *      SILENTLY. This module reads deriveMessages() for message evidence.
 *      The ONE exception (0.2.9): the compaction checkpoint scan reads
 *      `session.snapshotEvents?.()` — the guarded, host-contracted accessor
 *      (verified in app.asar dsh-api-session-controller/lib/types/history.js
 *      and used the same way by the ACP plugin) — never `session.events`,
 *      and always behind typeof checks, degrading to "no signal" silently
 *      (a bonus channel, unlike the message evidence below).
 *   2. Degradation must be LOUD: a missing deriveMessages or an empty
 *      projection in a session that has claimed text warns once per agent, so
 *      a broken host surface is visible in the log instead of silently
 *      collapsing every decision to "low".
 */

import {
  classifyStep,
  textOfContent,
  foldVolume,
  toolCallWithoutReasoning,
  toolCallsOf,
  toolErrorSourcesOf,
  toolErrorSourcesOfMessage,
} from './policy.js'
import {
  contextPressureRatio,
  sessionTokensOf,
} from './routing.js'
import { createProjectionFace, SIGNAL_KEYS } from './projection-face.js'

/** The durable `source` block of one user message, when present. */
function userSourceOf(message) {
  return message && message.source && typeof message.source === 'object' ? message.source : null
}

/**
 * Is this user-role message an actual USER BRIEF?
 *
 * DSH 0.2.1 inserts several synthetic user-role messages into the projection
 * (a census of the field logs found, per 36 h: skill-catalog snapshots,
 * compaction checkpoints, ACP nudges, adjacent-agent relays, subagent
 * settlement notices, runtime-context snapshots, model-switch notices,
 * approval notices, plugin messages). Their durable `source.kind` names the
 * origin: only `"user"` is composer input. Treating a notice as a brief used
 * to open a phantom task — resetting the epoch, the carry and the warm-up,
 * and charging its text to channel ② (skill catalogs alone run thousands of
 * characters) — so the filter is REQUIRED for correct drift behavior.
 *
 * A message without `source` (legacy v0/v3 replayed projections carry none)
 * is accepted: there is no marker to judge by, and dropping it would lose
 * real briefs on replayed logs.
 */
function isGenuineUserBrief(message) {
  // Replayed v0/v3 tool results arrive as USER-role blocks: they are tool
  // output, never a composer brief (a resumed window must not anchor on them).
  if (message && Array.isArray(message.content)
    && message.content.some((part) => part && part.type === 'tool-result')) return false
  const source = userSourceOf(message)
  if (!source) return true
  if (source.form === 'notice' || source.form === 'relay') return false
  return source.kind === 'user'
}

/** A settlement/relay notice: the orchestration RETURN moment (0.2.1). */
function isSubagentReturnNotice(message) {
  const source = userSourceOf(message)
  return !!source && (source.kind === 'subagent-settled' || source.kind === 'agent-message')
}

/** Plain text of one claimed user message (content may be blocks or a string). */
function claimedText(message) {
  if (!message) return ''
  if (typeof message.content === 'string') return message.content
  if (Array.isArray(message.content)) return textOfContent(message.content)
  return ''
}

/** Last genuine user BRIEF text, as a fallback when no claim was observed
 *  yet. Notices/checkpoints/snapshots are skipped: a resumed window must
 *  anchor on the user's own words, not on the host's synthetic insertions. */
function lastUserText(messages) {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i]
    if (!msg) continue
    const role = typeof msg.role === 'string' ? msg.role : msg.type
    if (role === 'user' && isGenuineUserBrief(msg)) {
      if (Array.isArray(msg.content)) {
        const text = textOfContent(msg.content)
        if (text.trim()) return text
      } else if (typeof msg.content === 'string' && msg.content.trim()) {
        return msg.content
      }
    }
    if (i < Math.max(0, messages.length - 8)) break
  }
  return ''
}

/** Does the whole projection contain a tool call with no thinking block?
 *  SHAPE FACT ONLY: this says nothing about whether thinking was off — models
 *  like kimi-K3 emit no reasoning block before tool calls with thinking ON
 *  (measured 2026-10-10, session eb12fb23: K3 @ low produced reasoning blocks
 *  on steps 1/3 but none on the tool-call step 2 of the same turn). The host
 *  combines this shape with decision-store provenance before pinning off. */
function offShapeIn(messages) {
  for (const msg of messages) {
    if (!msg || !Array.isArray(msg.content)) continue
    const role = typeof msg.role === 'string' ? msg.role : msg.type
    if (role === 'assistant' && toolCallWithoutReasoning(msg.content)) return true
  }
  return false
}

/** A fresh, empty step bucket. `epoch` scopes it to one task (channel ①). */
function newBucket(tick, epoch) {
  return {
    calls: [],
    errors: 0,
    repeats: 0,
    volume: 0,
    effective: 0,
    sources: {},
    tick,
    epoch,
    /** callIds of orchestration calls issued by this assistant batch. A result
     *  may only raise the return bump when its own callId is in here. */
    subagentCallIds: [],
    /** How many orchestration calls the batch issued (id-less legacy batches). */
    subagentCalls: 0,
    /** callIds whose return bump already fired (once per call, not per batch). */
    subagentFired: new Set(),
  }
}

/** How many messages of each end are remembered to resync a shrunken projection. */
const DIGEST_LIMIT = 8

/** Cheap stable identity of one derived message (role + call id + text head). */
function signatureOf(message) {
  if (!message || typeof message !== 'object') return ''
  const role = typeof message.role === 'string' ? message.role : String(message.type || '')
  const callId = typeof message.toolCallId === 'string' ? message.toolCallId : ''
  let text = ''
  try {
    text = typeof message.content === 'string' ? message.content : textOfContent(message.content)
  } catch (_unreadable) { text = '' }
  return role + '\u0000' + callId + '\u0000' + String(text).slice(0, 96)
}

/**
 * Where to resume after the projection SHRANK.
 *
 * Neither extreme is safe: replaying the replacement double-counts evidence we
 * already folded, and skipping it loses the suffix the host appended in the
 * same generation. Both a kept PREFIX (checkpoint appended at the end) and a
 * kept SUFFIX (compaction dropped the head) are real, so match the remembered
 * head/tail digests and resume right after the longest overlap. With no overlap
 * at all the whole replacement is genuinely new — scan it from zero.
 */
function resyncStart(state, messages) {
  const sigs = messages.map(signatureOf)
  let resume = 0
  const head = state.headSigs
  while (resume < head.length && resume < sigs.length && head[resume] === sigs[resume]) resume += 1
  const tail = state.tailSigs
  const limit = Math.min(tail.length, sigs.length)
  for (let len = limit; len > 0; len -= 1) {
    const needle = tail.slice(tail.length - len)
    for (let at = sigs.length - len; at >= 0; at -= 1) {
      let same = true
      for (let i = 0; i < len; i += 1) {
        if (sigs[at + i] !== needle[i]) { same = false; break }
      }
      if (same) {
        if (at + len > resume) resume = at + len
        break
      }
    }
  }
  return resume
}

/** Remember the consumed ends of the projection for the next shrink resync. */
function digest(state, messages) {
  const total = messages.length
  const head = []
  for (let i = 0; i < total && i < DIGEST_LIMIT; i += 1) head.push(signatureOf(messages[i]))
  const tail = []
  for (let i = Math.max(0, total - DIGEST_LIMIT); i < total; i += 1) tail.push(signatureOf(messages[i]))
  state.headSigs = head
  state.tailSigs = tail
  state.seenMessages = total
}

const CLASS_RANK = { trivial: 0, standard: 1, engineering: 2, hard: 3 }

/**
 * Tools whose RESULT means "an orchestration step returned; the parent
 * must integrate it" (0.2.9 channel-① event). Foreground runs land as the
 * call's own tool result; background settle notifications that arrive as
 * the original call's tool result are covered by the same fold.
 */
const SUBAGENT_TOOLS = new Set(['subagent', 'subagent_fork', 'workflow'])

/**
 * Engine-agnostic compaction checkpoint test over session EVENTS
 * (verified against app.asar @deepseek-ai/dsh-compaction and the ACP
 * engine, which both land checkpoints through the same primitives):
 * a user/message event whose source marks it as a compaction checkpoint,
 * or a compaction/end lifecycle event.
 */
function isCompactionEvent(event) {
  if (!event || typeof event.type !== 'string') return false
  if (event.type === 'compaction/end') return true
  if (event.type !== 'user/message') return false
  const source = event.data && event.data.source
  return !!source && (source.plugin === 'compact' || source.kind === 'compact-checkpoint')
}

/**
 * Create the signal collector.
 *
 * @param opts.config   () => live normalized runtime config (volatile-safe getter)
 * @param opts.logger   host logger ({ info, warn })
 * @param opts.projections  the optional sessionProjections service, or undefined
 * @param opts.compress     optional { ratio(pieces) } from lib/compress.js;
 *                          absent = no discount (raw tokens, pre-0.2.8 behavior)
 * @param opts.fingerprint  optional (canonicalArguments) => bounded string;
 *                          production injects SHA-256 so large write arguments
 *                          do not stay resident in the long window.
 */
export function createSignals(opts) {
  const configOf = opts && typeof opts.config === 'function' ? opts.config : () => ({})
  const logger = (opts && opts.logger) || console
  /**
   * A service object, or a thunk resolving it at collect time. The thunk is
   * important: the plugin has no hard `sessionProjections` dependency, so the
   * host may register the service AFTER this module is applied. Resolving at
   * apply time used to freeze `undefined` for the process lifetime.
   */
  const projectionSource = opts && opts.projections
  const projectionsOf = () => {
    try {
      return typeof projectionSource === 'function' ? projectionSource() : projectionSource
    } catch (_unavailable) {
      return undefined
    }
  }
  const compress = opts && opts.compress
  const fingerprint = opts && typeof opts.fingerprint === 'function' ? opts.fingerprint : undefined

  /** Per-agent state. One entry per live agent; nothing is shared. */
  const states = new WeakMap()

  function stateOf(agent) {
    let state = states.get(agent)
    if (state !== undefined) return state
    state = {
      claimed: new Map(),
      /** Per-turn occurrence ledgers pair each physical composer brief with
       *  exactly one claim event. A text-only set cannot do that: two identical
       *  messages, or a branch replay, would collapse to one occurrence. */
      claimLedger: new Map(),
      projectionLedger: new Map(),
      lastTurn: -1,
      seenMessages: 0,
      /** Ends of the consumed projection, used to resync a shrink without
       *  replaying old evidence or dropping a genuine appended suffix. */
      headSigs: [],
      tailSigs: [],
      /** Step counter: one collect() = one step; window ages are measured in it. */
      tick: 0,
      /** Channel ④ origin anchor of the open task. */
      taskOpen: false,
      claimTick: -1,
      origin: { cls: 'standard', reason: [] },
      /**
       * Task epoch: increments on every REAL task boundary. The short
       * window reads only current-epoch buckets (a new task starts from
       * zero error evidence; `carry` is the cross-task channel), while the
       * long volume window spans epochs — context pressure does not reset
       * when the user sends a new command.
       */
      epoch: 0,
      /** Channel ① carry (+1 while inside the short window of the new task). */
      carry: 0,
      carryTick: -1,
      /** Ticks at which a todo completion bump fired (short-window decay). */
      todoEvents: [],
      /** Ticks at which a subagent/workflow result landed (short-window decay). */
      subagentEvents: [],
      /** Ticks at which a compaction checkpoint landed (NOT epoch-cleared). */
      compactionEvents: [],
      /** Watermark into session.snapshotEvents() for the compaction scan. */
      eventWatermark: 0,
      /** Previous todos projection snapshot (content -> status). */
      prevTodos: null,
      offShapeHistory: false,
      /**
       * Evidence ring: sealed step buckets (oldest first, capped at
       * longWindow) plus one open `pending` bucket. The SHORT window reads
       * the newest shortWindow buckets with decay weights; the LONG window
       * reads the whole ring. `seen` counts call keys across ring+pending
       * for identical-argument repeat detection.
       */
      ring: [],
      pending: null,
      seen: new Map(),
      /** Channel ② brief entries: { tick, tokens, effective, source }.
       *  One physical brief produces exactly one entry: the claim path only
       *  opens a task when the projection has not already counted the same
       *  text (see `onClaimed`), so no per-entry claim flag is needed. */
      briefs: [],
      /** Host projection branch identity (`session.surface.replaceGeneration`).
       *  A change means the whole projection was REPLACED, not compacted: the
       *  derived evidence is rebuilt instead of being resynced. */
      replaceGeneration: undefined,
      warned: Object.create(null),
    }
    states.set(agent, state)
    return state
  }

  function warnOnce(state, key, message) {
    if (state.warned[key]) return
    state.warned[key] = true
    logger.warn('[effort-router] ' + message)
  }

  function warmUpSteps(cfg) {
    const n = Number(cfg && cfg.warmUpSteps)
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 3
  }

  function shortWindowOf(cfg) {
    const n = Number(cfg && cfg.shortWindow)
    return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 6
  }

  function longWindowOf(cfg) {
    const n = Number(cfg && cfg.longWindow)
    return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 32
  }

  /** gzip-discounted effective tokens of one volume fold. */
  function effectiveOf(cfg, fold) {
    if (!compress || cfg.compressDiscount === false) return fold.tokens
    const measured = compress.ratio(fold.pieces)
    if (!measured) return fold.tokens
    return Math.round(fold.tokens * measured.ratio)
  }

  /**
   * Open a task: classify the origin ONCE, apply the warm-up merge rule,
   * and (on a real boundary) carry an unresolved failure into the new
   * task's short window. Merged continuations (a follow-up inside the
   * warm-up) keep the stronger origin and restart the warm-up — they are
   * the same task.
   */
  function openTask(state, cfg, text, turn, source = 'claim') {
    const merged = state.taskOpen
      && state.claimTick >= 0
      && state.tick - state.claimTick <= warmUpSteps(cfg)
    if (state.taskOpen && !merged) {
      // Carry reads the PREVIOUS epoch's short window, then the epoch
      // flips: the new task's error evidence starts from zero.
      state.carry = cfg.carryUnresolved !== false && shortSums(state, cfg).errors > 0 ? 1 : 0
      state.carryTick = state.tick
      state.todoEvents = []
      state.subagentEvents = []
      // compactionEvents is NOT cleared: the lossy map is still the map
      // after a task boundary (the risk is context-bound, not task-bound).
      state.epoch += 1
      // An open bucket belongs to the previous task: seal it into the old
      // epoch so its evidence cannot leak into the new task's window.
      if (state.pending) {
        seal(state, state.pending, longWindowOf(cfg))
        state.pending = null
      }
    }
    if (text) {
      const next = classifyStep({ text }, cfg)
      if (!merged || CLASS_RANK[next.stepClass] > CLASS_RANK[state.origin.cls]) {
        state.origin = { cls: next.stepClass, reason: next.reason }
      }
      // Channel ② brief entry (every originating message adds information).
      const fold = foldVolume(text)
      state.briefs.push({
        tick: state.tick,
        tokens: fold.tokens,
        effective: effectiveOf(cfg, fold),
        source,
      })
    } else if (!merged) {
      // Empty origin (e.g. a subagent whose spawn text never surfaced):
      // standard by default — the approved subagent fallback.
      state.origin = { cls: 'standard', reason: [] }
    }
    state.taskOpen = true
    state.claimTick = state.tick
    if (typeof turn === 'number' && turn > state.lastTurn) state.lastTurn = turn
    // Prune brief entries beyond the long window (measured in steps).
    const horizon = state.tick - longWindowOf(cfg)
    while (state.briefs.length > 0 && state.briefs[0].tick < horizon) state.briefs.shift()
  }

  /** Collect messages through the session projection (never the raw log). */
  function messagesOf(agent, state) {
    try {
      const session = agent && agent.session
      if (session && typeof session.deriveMessages === 'function') {
        return session.deriveMessages()
      }
      state.noApi = true
      warnOnce(
        state,
        'api',
        'session.deriveMessages is not a function on this host; '
        + 'effort scheduling degrades to brief-only classification. '
        + 'Check the plugin against this DSH version.',
      )
    } catch (error) {
      warnOnce(state, 'api-throw', 'deriveMessages failed: ' + String((error && error.message) || error))
    }
    return []
  }

  /** Seal a bucket into the ring and evict the oldest beyond the LONG window. */
  function seal(state, bucket, windowSize) {
    state.ring.push(bucket)
    while (state.ring.length > windowSize) {
      const old = state.ring.shift()
      for (const key of old.calls) {
        const n = (state.seen.get(key) || 0) - 1
        if (n <= 0) state.seen.delete(key)
        else state.seen.set(key, n)
      }
    }
  }

  /**
   * Occurrence ledgers: each composer brief is one claim observation and one
   * projection observation. Matching is by text within the short retention
   * window, but each occurrence is consumed at most once, so repeated identical
   * messages stay distinct.
   */
  function addOccurrence(ledger, turn, text, matched, brief) {
    const entries = ledger.get(turn)
    const entry = { text, matched, brief: brief || null }
    if (entries) entries.push(entry)
    else ledger.set(turn, [entry])
    return entry
  }

  /** Consume the newest unmatched occurrence of this text, if any. */
  function takeOccurrence(ledger, text) {
    const needle = text.trim()
    if (!needle) return null
    let found = null
    for (const entries of ledger.values()) {
      for (let index = entries.length - 1; index >= 0; index -= 1) {
        const entry = entries[index]
        if (!entry.matched && entry.text === needle) found = entry
      }
    }
    // Iteration order is oldest turn first; keep the newest match instead of
    // the first so late claims pair with the most recent projection copy.
    if (found) found.matched = true
    return found
  }

  /**
   * callIds carried by a v4 tool-result message. The host puts the id in
   * `toolCallId` and, on some builds, also in `source.callId`.
   */
  function resultCallIdsOfMessage(message) {
    const ids = []
    const push = (value) => {
      if (typeof value === 'string' && value && !ids.includes(value)) ids.push(value)
    }
    if (message && typeof message === 'object') {
      push(message.toolCallId)
      if (message.source && typeof message.source === 'object') push(message.source.callId)
    }
    return ids
  }

  /** callIds carried by v0/v3 user-role `tool-result` blocks. */
  function resultCallIdsOfContent(content) {
    const ids = []
    if (!Array.isArray(content)) return ids
    for (const part of content) {
      if (!part || part.type !== 'tool-result') continue
      if (typeof part.callId === 'string' && part.callId && !ids.includes(part.callId)) ids.push(part.callId)
      if (typeof part.toolCallId === 'string' && part.toolCallId && !ids.includes(part.toolCallId)) ids.push(part.toolCallId)
      if (part.source && typeof part.source.callId === 'string' && part.source.callId
        && !ids.includes(part.source.callId)) ids.push(part.source.callId)
    }
    return ids
  }

  /**
   * Fold ONE tool result into the current assistant-call bucket. Shared by both
   * result shapes (v4 `role:"tool"` messages and replayed v0/v3 `tool-result`
   * blocks); only the error count differs between them.
   *
   * The bucket is NOT sealed here. Parallel calls return one role="tool"
   * message each, and sealing per result made the first result close the batch
   * while later results became empty buckets — diluting decay and pushing the
   * real error bucket towards the window edge. The batch is sealed when the
   * next assistant call batch arrives or the task boundary moves.
   */
  function foldResult(state, sources, content, cfg, callIds) {
    const bucket = state.pending ?? newBucket(state.tick, state.epoch)
    bucket.errors += sources.length
    for (const source of sources) bucket.sources[source] = (bucket.sources[source] || 0) + 1
    const fold = foldVolume(content)
    bucket.volume += fold.tokens
    bucket.effective += effectiveOf(cfg, fold)
    noteSubagentReturn(state, bucket, cfg, callIds || [])
    state.pending = bucket
  }

  /**
   * Attribute ONE result to the orchestration call that produced it.
   *
   * The old check asked only "does this batch contain a subagent call?", so a
   * parallel sibling result (a read next to a subagent call) raised the return
   * bump and the real return could arrive later unnoticed. Ownership is now by
   * callId; a result with NO id at all is accepted only when the batch holds a
   * single unambiguous orchestration call, and legacy mixed batches stay
   * silent instead of guessing. A disabled channel records nothing, so
   * re-enabling cannot replay returns that landed unwatched.
   */
  function noteSubagentReturn(state, bucket, cfg, callIds) {
    if (cfg && cfg.subagentReturnBump === false) return
    const owned = bucket.subagentCallIds
    if (owned.length === 0) {
      // Legacy projections carry no callId at all: attribution is impossible,
      // so a batch that issued orchestration calls may fire ONCE (the whole
      // batch is one step, and the event list is per tick anyway). Mixed
      // batches with real ids never reach this branch.
      if (bucket.subagentCalls === 0) return
      if (bucket.subagentFired.has('')) return
      bucket.subagentFired.add('')
      state.subagentEvents.push(state.tick)
      return
    }
    let matched = null
    for (const id of callIds) {
      if (owned.includes(id) && !bucket.subagentFired.has(id)) { matched = id; break }
    }
    if (matched === null) return
    bucket.subagentFired.add(matched)
    state.subagentEvents.push(state.tick)
  }

  /**
   * Detect a REPLACED projection branch.
   *
   * A shorter projection is not enough to tell compaction from replacement, so
   * length is never used as evidence (see scanFresh's resync). The host exposes
   * the real fact: `session.surface.replaceGeneration` increments whenever the
   * projection is swapped for a different branch (edit/restore/regenerate). On
   * such a change every derived observation — origin anchor, seen-call table,
   * evidence ring, brief volumes, shape flag — belongs to the OLD branch and is
   * rebuilt from the new one atomically. Telemetry channels that follow the
   * session event log (compaction bumps) survive: they are bound to the session,
   * not to the branch text.
   */
  function detectProjectionReplacement(agent, state, messages) {
    const surface = agent && agent.session && agent.session.surface
    if (!surface || typeof surface.replaceGeneration !== 'number') return
    const generation = surface.replaceGeneration
    if (state.replaceGeneration === undefined) {
      state.replaceGeneration = generation
      return
    }
    if (state.replaceGeneration === generation) return
    state.replaceGeneration = generation
    state.ring = []
    state.pending = null
    state.seen = new Map()
    state.briefs = []
    state.claimed = new Map()
    state.claimLedger = new Map()
    state.projectionLedger = new Map()
    state.offShapeHistory = offShapeIn(messages)
    state.taskOpen = false
    state.claimTick = -1
    state.origin = { cls: 'standard', reason: [] }
    state.carry = 0
    state.carryTick = -1
    state.todoEvents = []
    state.subagentEvents = []
    state.prevTodos = null
    state.epoch += 1
    // Re-read the replacement from its first message: the old watermark says
    // nothing about a different branch.
    state.seenMessages = 0
    state.headSigs = []
    state.tailSigs = []
  }

  /**
   * Fold newly appended messages into the evidence windows.
   * Tool results arrive in two shapes:
   *   - v4 (current DSH): first-class `role: "tool"` messages — isError at
   *     message level, plain text blocks (audit R1: the 0.2.x collector only
   *     read the v0/v3 shape, so on v4 the window's errors and volume were
   *     stuck at 0 and escalateOnErrors / the volume ladders never fired);
   *   - v0/v3 (replayed logs): user-role messages carrying
   *     { type: "tool-result" } blocks.
   * The shapes are mutually exclusive per session in the 200k-event audit
   * corpus, and the seenMessages watermark scans each message exactly once,
   * so no per-callId dedupe table is kept; the id fields (msg.toolCallId /
   * msg.source.callId) are in place if a mixed-shape history ever appears.
   *
   * A v4 plain-text user message the claim stream never announced opens a
   * task synthetically (interjection / question answer / resumed window).
   *
   * `cfg` is the step's config, passed in by collect() so the fold does not
   * re-read the volatile snapshot a second time per step.
   */
  function scanFresh(state, messages, cfg, turn) {
    if (cfg && cfg.subagentReturnBump === false) {
      // Blind means blind: do not accumulate events that a later re-enable
      // would replay. The re-enabled window starts from the next notice.
      state.subagentEvents.length = 0
    }
    let start = state.seenMessages
    if (messages.length < state.seenMessages) {
      // The projection shrank (compaction, branch switch): resume after the
      // longest overlap instead of replaying or dropping the replacement, and
      // re-derive the shape flag because the offending turn may be gone.
      start = resyncStart(state, messages)
      state.offShapeHistory = offShapeIn(messages)
    } else if (messages.length === state.seenMessages) {
      return
    }
    const windowSize = longWindowOf(cfg)
    const fresh = messages.slice(start)
    // A user instruction followed by assistant/tool messages is a RESUMED
    // task (work already happened under it) — its warm-up is expired.
    const followedByWork = (index) => {
      for (let i = index + 1; i < fresh.length; i += 1) {
        const role = fresh[i] && (typeof fresh[i].role === 'string' ? fresh[i].role : fresh[i].type)
        if (role === 'assistant' || role === 'tool') return true
      }
      return false
    }
    for (let index = 0; index < fresh.length; index += 1) {
      const msg = fresh[index]
      if (!msg) continue
      const role = typeof msg.role === 'string' ? msg.role : msg.type
      if (role === 'assistant') {
        const content = Array.isArray(msg.content) ? msg.content : null
        if (!content) continue
        if (toolCallWithoutReasoning(content)) state.offShapeHistory = true
        const calls = toolCallsOf(content, fingerprint)
        if (calls.length === 0) continue
        // A new assistant call batch starts: seal the previous batch (its
        // results either already folded or never arrived).
        if (state.pending) {
          seal(state, state.pending, windowSize)
          state.pending = null
        }
        if (!state.pending) state.pending = newBucket(state.tick, state.epoch)
        for (const call of calls) {
          const n = state.seen.get(call.key) || 0
          state.seen.set(call.key, n + 1)
          state.pending.calls.push(call.key)
          if (SUBAGENT_TOOLS.has(call.name)) {
            state.pending.subagentCalls += 1
            if (call.callId && !state.pending.subagentCallIds.includes(call.callId)) {
              state.pending.subagentCallIds.push(call.callId)
            }
          }
          if (n >= 1) state.pending.repeats += 1
        }
      } else if (role === 'tool') {
        // v4: message-level error flag + result volume; the assistant batch
        // stays open so parallel results share its bucket.
        foldResult(state, toolErrorSourcesOfMessage(msg), msg.content, cfg, resultCallIdsOfMessage(msg))
      } else if (role === 'user') {
        const content = Array.isArray(msg.content) ? msg.content : null
        // Synthetic inserts (0.2.1): the settlement notice and the adjacent-
        // agent relay mark an orchestration RETURN — the parent must now
        // integrate the result. They are never briefs (see below).
        if (isSubagentReturnNotice(msg)) {
          if (cfg.subagentReturnBump !== false) state.subagentEvents.push(state.tick)
        }
        if (typeof msg.content === 'string' || (content && !content.some((part) => part && part.type === 'tool-result'))) {
          // Plain user text (v4): a synthetic task boundary when the claim
          // stream never announced it (already-claimed text is skipped).
          // ONLY genuine composer briefs open a task — a runtime-context
          // snapshot, skill catalog, checkpoint or plugin notice must not
          // reset the origin anchor, the epoch window or the carry.
          if (isGenuineUserBrief(msg)) {
            const text = claimedText(msg)
            if (text.trim() && !takeOccurrence(state.claimLedger, text)) {
              const bucket = state.claimed.get(turn)
              if (bucket) bucket.push(text)
              else state.claimed.set(turn, [text])
              openTask(state, cfg, text, turn, 'projection')
              const entry = state.briefs[state.briefs.length - 1]
              addOccurrence(state.projectionLedger, turn, text.trim(), false, entry)
              if (followedByWork(index)) {
                state.claimTick = state.tick - warmUpSteps(cfg) - 1
              }
            } else {
              // A claim event already opened this physical brief. Record the
              // projection side as matched so a second claim cannot reuse it.
              addOccurrence(state.projectionLedger, turn, text.trim(), true)
            }
          }
          continue
        }
        if (!content) continue
        // v0/v3: tool results arrive as user-role tool-result blocks.
        foldResult(state, toolErrorSourcesOf(content), content, cfg, resultCallIdsOfContent(content))
      }
    }
    digest(state, messages)
  }

  /**
   * Fold newly appended session EVENTS into the compaction channel (0.2.9).
   * Reads session.snapshotEvents?.() behind guards — never session.events
   * (design rule 1). The event log grows across compactions (a checkpoint
   * is itself an event), so the watermark is monotonic within a session; a
   * shrink (branch switch, host reload) resyncs silently. Advisory like the
   * projections: any failure degrades to "no signal" without a warning.
   *
   * The scan is SKIPPED whole when `compactionBump` is off: snapshotEvents()
   * materializes the session's whole event array, and paying that per step for
   * a disabled channel is pure waste. The watermark drops to -1 while off so
   * re-enabling adopts the current log as the baseline instead of replaying
   * checkpoints that landed unwatched.
   */
  function scanCompactionEvents(agent, state, cfg) {
    try {
      if (cfg && cfg.compactionBump === false) {
        state.compactionEvents.length = 0
        state.eventWatermark = -1
        return
      }
      const session = agent && agent.session
      if (!session || typeof session.snapshotEvents !== 'function') return
      const seq = Number.isSafeInteger(session.seq) ? session.seq : undefined

      if (state.eventWatermark < 0) {
        // Re-enabled after being off: adopt the current end as the baseline.
        // session.seq avoids materializing the log; older hosts fall back to
        // one whole snapshot (only on the re-enable step).
        if (seq !== undefined) {
          state.eventWatermark = seq
          return
        }
        const current = session.snapshotEvents()
        state.eventWatermark = Array.isArray(current) ? current.length : 0
        return
      }
      if (seq !== undefined) {
        if (seq < state.eventWatermark) {
          // Branch switch / restore shrank the log: resync without re-bumping.
          state.eventWatermark = seq
          return
        }
        if (seq === state.eventWatermark) return
      }
      // Host 0.2.1 supports a fromSeq offset. Read ONLY the unseen suffix so a
      // long session does not copy its entire event log on every step.
      const events = session.snapshotEvents(state.eventWatermark)
      if (!Array.isArray(events) || events.length === 0) {
        if (seq !== undefined) state.eventWatermark = seq
        return
      }
      for (const event of events) {
        if (isCompactionEvent(event)) {
          state.compactionEvents.push(state.tick)
          break
        }
      }
      state.eventWatermark = seq !== undefined ? seq : state.eventWatermark + events.length
    } catch (_advisory) { /* a bonus channel degrades silently */ }
  }

  /** Decay weight of one bucket by recency rank (0 = newest). */
  function decayAt(cfg, age) {
    const weights = Array.isArray(cfg.errorDecay) && cfg.errorDecay.length > 0
      ? cfg.errorDecay
      : [1]
    return weights[Math.min(age, weights.length - 1)]
  }

  /**
   * SHORT-window sums: the newest shortWindow sealed buckets of the CURRENT
   * task epoch plus the open one, decay-weighted (newest first). Raw counts
   * ride along for the log. Buckets of previous epochs are invisible here
   * (the long volume window still reads them).
   */
  function shortSums(state, cfg) {
    const size = shortWindowOf(cfg)
    const buckets = []
    for (const bucket of state.ring) {
      if (bucket.epoch === state.epoch) buckets.push(bucket)
    }
    if (state.pending) buckets.push(state.pending)
    const start = Math.max(0, buckets.length - size)
    let errors = 0
    let repeats = 0
    let weightedErrors = 0
    let weightedRepeats = 0
    const errorSources = {}
    for (let i = start; i < buckets.length; i += 1) {
      const age = buckets.length - 1 - i
      const w = decayAt(cfg, age)
      errors += buckets[i].errors
      repeats += buckets[i].repeats
      weightedErrors += buckets[i].errors * w
      weightedRepeats += buckets[i].repeats * w
      for (const [source, count] of Object.entries(buckets[i].sources || {})) {
        errorSources[source] = (errorSources[source] || 0) + count
      }
    }
    return { errors, repeats, weightedErrors, weightedRepeats, errorSources }
  }

  /** LONG-window sums over the whole ring plus the open bucket. */
  function longSums(state) {
    let volume = 0
    let effective = 0
    let toolCalls = 0
    // Trailing run of identical tool names across the window. OBSERVATION
    // ONLY (audit R4.3): recorded in the decision log so a future version can
    // judge whether "stuck on one tool" deserves its own escalation; it does
    // not enter any decision now.
    let consecSameTool = 0
    let lastName = null
    const walk = (bucket) => {
      volume += bucket.volume
      effective += bucket.effective
      toolCalls += bucket.calls.length
      for (const key of bucket.calls) {
        const bar = key.indexOf('|')
        const name = bar < 0 ? key : key.slice(0, bar)
        if (name === lastName) consecSameTool += 1
        else {
          lastName = name
          consecSameTool = 1
        }
      }
    }
    for (const bucket of state.ring) walk(bucket)
    if (state.pending) walk(state.pending)
    return { volume, effective, toolCalls, consecSameTool }
  }

  /** Keep the claim ledgers bounded over long sessions. */
  function prune(state, turn) {
    for (const key of state.claimed.keys()) {
      if (key < turn - 4) state.claimed.delete(key)
    }
    for (const ledger of [state.claimLedger, state.projectionLedger]) {
      for (const key of ledger.keys()) {
        if (key < turn - 4) ledger.delete(key)
      }
    }
  }

  /**
   * A claimed user message opens a task (channel ④): classify the origin,
   * apply the warm-up merge rule, and carry an unresolved failure forward
   * on a real boundary.
   */
  function onClaimed(payload) {
    const agent = payload && payload.agent
    const message = payload && payload.message
    if (!agent || !message) return
    const text = claimedText(message)
    if (!text) return
    const cfg = configOf()
    const state = stateOf(agent)
    const turn = typeof payload.turn === 'number' ? payload.turn : state.lastTurn

    const claims = state.claimed.get(turn)
    if (claims) claims.push(text)
    else state.claimed.set(turn, [text])
    // The projection may already have counted this physical brief (the host
    // appends the message before the inbox claim fires). Consume that entry
    // instead of opening a second task: no double volume, no epoch flip, no
    // warm-up restart from a late claim.
    const echo = takeOccurrence(state.projectionLedger, text)
    addOccurrence(state.claimLedger, turn, text.trim(), !!echo)
    if (!echo) openTask(state, cfg, text, turn)
    prune(state, turn)
  }

  /** Session-header facts readable without a service. */
  function depthOf(agent) {
    const header = agent && agent.session && agent.session.header
    if (header && Number.isFinite(header.delegationDepth)) return header.delegationDepth
    if (agent && agent.parentAgent != null) return 1
    return 0
  }

  /**
   * Optional session projections that sharpen the decision. Every read is
   * advisory — a missing service or an unreadable unit degrades to "no signal".
   */
  function projectionSignals(agent, cfg, state) {
    const out = {
      pressure: null,
      sessionTokens: 0,
      delegationDepth: depthOf(agent),
      frugal: false,
      frugalWhy: '',
      // Read-only observability: these fields let the decision log distinguish
      // "the host has no projection service" from "the key is present but
      // empty" and from "a real todo transition happened".
      projectionsAvailable: false,
      contextPressureAvailable: false,
      tokenUsageAvailable: false,
      todosAvailable: false,
      todosCount: 0,
      todoTransitions: 0,
    }
    const projections = createProjectionFace(projectionsOf())
    if (projections && agent && agent.session) {
      out.projectionsAvailable = true
      // One scoped snapshot (rc.5) or three registry reads (≤ rc.3): the face
      // owns that difference. A throw means "unreadable", which stays distinct
      // from a present-but-empty value.
      let available = null
      try {
        available = projections.readKeys(agent.session, SIGNAL_KEYS)
      } catch (_unreadable) {
        available = null
      }
      const read = (key) => (available ? available[key] : undefined)
      const pressureState = read('contextPressure')
      out.contextPressureAvailable = pressureState !== undefined
      out.pressure = contextPressureRatio(pressureState)
      const tokenUsageState = read('tokenUsage')
      out.tokenUsageAvailable = tokenUsageState !== undefined && tokenUsageState !== null
      out.sessionTokens = sessionTokensOf(tokenUsageState)
      // Channel ① todo completion: a status TRANSITION to completed inside
      // the short window bumps +1 (the next subtask is starting). Items are
      // matched by content, so a rewritten todo list produces no false
      // completions; several completions in one step fire one bump.
      if (cfg.todoBump === false) {
        // Disabled means blind: discard the comparison baseline so re-enabling
        // primes on the next snapshot instead of replaying old completions.
        state.prevTodos = null
        state.todoEvents.length = 0
      } else {
        const todos = read('todos')
        out.todosAvailable = todos !== undefined
        out.todosCount = Array.isArray(todos) ? todos.length : 0
        if (Array.isArray(todos)) {
          const curr = new Map()
          for (const item of todos) {
            if (item && typeof item.content === 'string') curr.set(item.content, item.status)
          }
          if (state.prevTodos) {
            let completed = 0
            for (const [content, status] of curr) {
              const prev = state.prevTodos.get(content)
              if ((status === 'completed' || status === 'done') && prev !== undefined && prev !== status) {
                completed += 1
              }
            }
            out.todoTransitions = completed
            if (completed > 0) state.todoEvents.push(state.tick)
            // Keep the event list bounded to the window's reach.
            const horizon = state.tick - shortWindowOf(cfg) - 1
            while (state.todoEvents.length > 0 && state.todoEvents[0] < horizon) state.todoEvents.shift()
          }
          state.prevTodos = curr
        }
      }
    }
    // Subagents always read cheap. This used to be a `subagentPreferCheap`
    // policy default, and no config key ever exposed it. Since R5 landed the
    // branch IS reachable: a parent on Auto hands its child our scheduled level,
    // which the host interceptor classifies as inheritance and re-schedules,
    // so the child reaches collect() with delegationDepth > 0. If the demotion
    // ever needs an opt-out, expose it as a config key rather than reviving the
    // old policy default.
    if (out.delegationDepth > 0) {
      out.frugal = true
      out.frugalWhy = 'subagent'
    }
    const threshold = Number(cfg.contextPressure)
    if (threshold > 0 && out.pressure !== null && out.pressure >= threshold) {
      out.frugal = true
      out.frugalWhy = 'context pressure ' + Math.round(out.pressure * 100) + '%'
    }
    const budget = Number(cfg.sessionTokenBudget)
    if (budget > 0 && out.sessionTokens >= budget) {
      out.frugal = true
      out.frugalWhy = 'session token budget'
    }
    return out
  }

  /** Signals for the current step, computed from claims + session projection. */
  function collect(agent, payload, cfgOverride) {
    const cfg = cfgOverride ?? configOf()
    const state = stateOf(agent)
    const messages = messagesOf(agent, state)
    detectProjectionReplacement(agent, state, messages)
    const turn = typeof (payload && payload.turn) === 'number' ? payload.turn : state.lastTurn
    scanFresh(state, messages, cfg, turn)
    scanCompactionEvents(agent, state, cfg)
    if (turn > state.lastTurn) state.lastTurn = turn
    // Retention runs on EVERY step, not only when a claim arrives: a session
    // that never re-claims (projection-only growth) would otherwise grow both
    // ledgers without bound for the whole life of the session.
    prune(state, turn)
    state.tick += 1

    // Loud degradation: claims exist but the projection shows nothing at all
    // (only meaningful when the projection API itself is present).
    if (!state.noApi && messages.length === 0 && state.claimed.size > 0) {
      warnOnce(
        state,
        'empty',
        'deriveMessages() returned an empty projection although this session has claimed prompts; '
        + 'classification runs on the brief alone. Check the plugin against this DSH version.',
      )
    }

    if (!state.taskOpen) {
      // Resumed window with no observed claim: classify the last user text
      // once, with the warm-up already EXPIRED (the task's age is unknown —
      // a floor we cannot date would pin the whole resumed session).
      const text = state.claimed.get(turn)?.join('\n') ?? lastUserText(messages)
      openTask(state, cfg, text || '', turn, 'projection')
      // Warm-up covers the task's first warmUpSteps steps (tick-claimTick
      // <= warmUpSteps); a resumed task is one step BEYOND that horizon.
      state.claimTick = state.tick - warmUpSteps(cfg) - 1
    }

    const short = shortSums(state, cfg)
    const long = longSums(state)
    const projected = projectionSignals(agent, cfg, state)
    const shortSize = shortWindowOf(cfg)
    const todoBump = cfg.todoBump !== false
      && state.todoEvents.length > 0
      && state.tick - state.todoEvents[state.todoEvents.length - 1] < shortSize
      ? 1
      : 0
    const subagentReturn = cfg.subagentReturnBump !== false
      && state.subagentEvents.length > 0
      && state.tick - state.subagentEvents[state.subagentEvents.length - 1] < shortSize
      ? 1
      : 0
    const compaction = cfg.compactionBump !== false
      && state.compactionEvents.length > 0
      && state.tick - state.compactionEvents[state.compactionEvents.length - 1] < shortSize
      ? 1
      : 0
    // Prune the event lists beyond the window's reach (todoEvents prunes in
    // projectionSignals, where it folds).
    const eventHorizon = state.tick - shortSize - 1
    while (state.subagentEvents.length > 0 && state.subagentEvents[0] < eventHorizon) state.subagentEvents.shift()
    while (state.compactionEvents.length > 0 && state.compactionEvents[0] < eventHorizon) state.compactionEvents.shift()
    const carry = state.carry > 0 && state.tick - state.carryTick < shortSize ? state.carry : 0

    // Channel ② brief sums over the long window (steps).
    let briefRaw = 0
    let briefEffective = 0
    const horizon = state.tick - longWindowOf(cfg)
    for (const entry of state.briefs) {
      if (entry.tick < horizon) continue
      briefRaw += entry.tokens
      briefEffective += entry.effective
    }
    const currentBrief = state.briefs.length > 0 ? state.briefs[state.briefs.length - 1] : null

    return {
      turn,
      // Channel ④ origin anchor.
      originClass: state.origin.cls,
      originReason: state.origin.reason,
      warmup: state.tick - state.claimTick <= warmUpSteps(cfg),
      // Channel ① short-window evidence (decay-weighted + raw for the log).
      weightedErrors: short.weightedErrors,
      weightedRepeats: short.weightedRepeats,
      errorSources: short.errorSources,
      taskErrors: short.errors,
      taskRepeats: short.repeats,
      todoBump,
      subagentReturn,
      compaction,
      carry,
      // Channel ② long-window information volume (effective = discounted).
      briefVolume: briefEffective,
      toolVolume: long.effective,
      /** Observation fields for the decision log. */
      briefTokens: currentBrief ? currentBrief.tokens : 0,
      briefEffective: currentBrief ? currentBrief.effective : 0,
      briefVolumeRaw: briefRaw,
      toolVolumeRaw: long.volume,
      toolCalls: long.toolCalls,
      /** Trailing identical-tool run (observation only, audit R4.3). */
      consecSameTool: long.consecSameTool,
      /** Shape fact: a reasoning-less tool-call turn exists in history. The
       *  host decides whether it is POISON (provenance-gated); never read this
       *  as "thinking was off" on its own. */
      offShapeHistory: state.offShapeHistory,
      ...projected,
    }
  }

  // Collect + the claim listener are the whole public surface; per-agent state
  // stays private so nothing outside can hold (or mutate) a live entry.
  return { collect, onClaimed }
}
