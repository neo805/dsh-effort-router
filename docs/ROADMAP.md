# Roadmap / 待推进需求

Recorded 2026-10-10, after the 0.2.0 code-review pass. Items are ordered by
the maintainer's priority; nothing here is scheduled until explicitly picked
up.

## 0.2.19-agent.0 — cold Auto request-header serialization (LANDED)

Released 2026-11-19 (test baseline 370/370, no skips). This is a regression fix
for the cold-start Auto path on DSH 0.2.2-rc.3. An unresolved capability used to
make the capture return an own `reasoningEffort: undefined` property. DSH folds
the current selection into `request/header` and snapshots that event as strict
JSON; the own `undefined` aborted the append and the whole turn failed with
`session event "request/header" carries non-JSON-serializable data`.

The fix omits the key entirely when no concrete level exists, which is the host's
equivalent representation of "no explicit level". A Web shadow session created
after installing 0.2.19-agent.0 selected `deepseek-account/deepseek-flash/auto`,
completed two routing steps, persisted a serializable `request/header` with
`reasoningEffort=high`, and wrote only the explicit initial `auto` selection. The
Desktop profile was then upgraded through `plugin_manager`; all 13 `lib/*.js`
hashes match source and the plugin remains enabled with `defaultLevel=auto`.

## 0.2.18-agent.2 — capture revisions, occurrence accounting, cached history (BUILT; Web and Desktop live Auto smoke verified, producer visual pending)

Built 2026-11-16 (test baseline 369/369, no skips; Web RPC smoke verified on DSH
0.2.2-rc.3). Installed into the running Desktop profile on 2026-11-17 04:22 via
`plugin_manager` (`install_bundle`, stage=enable, application=applied); the
profile now resolves the artifact tarball, all 13 `lib/*.js` hashes match source,
and `/effort-router/state?view=config` reports enabled=true with defaultLevel=auto.
After a full Desktop restart, a live Auto turn was observed with only the explicit
`select auto` event, no plugin selection write through `turn/end`, and concrete
`high` request routing. Producer visual acceptance and the remaining edge-case
matrix are still open. This batch closes the modern-loop residue left after 0.2.18-agent.1:

- **T01** a raw-selection revision inside one step invalidates the stale capture
  and re-plans it against the new provider/model/effort; Auto → Auto on another
  model receives a concrete level instead of leaking the sentinel.
- **T02** the modern loop no longer reads the decision store as an echo witness and
  performs no scheduled-Auto `model.select()` at `turn/end`. A consumed manual
  pick stays manual across turns; the only selection write left is the guarded
  restore of an unsupported manual effort after safe omission. The legacy 0.2.1
  loop keeps its existing echo and request-rewrite semantics.
- **T03** brief claims are matched to projection occurrences one-for-one, covering
  projection-only, projection-first with late claims, and generation replacement
  replay. A global text boolean no longer swallows a second identical message.
- **T04** merged anchors consult the finished-session cache before replaying stored
  logs, and only a genuinely live session invalidates that cache; hook/session
  references are no longer treated as permanent live activity.
- **T05 / T06** trajectory pruning releases the owned caption and boundary marker
  before dropping row bookkeeping; hidden documents do no row scans, fetches or
  timer reschedules, and a single decorator-level visibility listener wakes each
  live root once when visible.
- **T07 / T08** maintainer documents distinguish the delivered modern no-write
  semantics from the historical 0.2.17 behaviour; the release is packed, the
  bundle hash matches source, and Web RPC plus live Desktop Auto smoke evidence is
  recorded. Producer visual acceptance and the remaining edge-case matrix stay open.

## 0.2.18-agent.1 — per-step projection only (LANDED)

Delivered 2026-11-16 (test baseline 356/356, no skips). The construction batch
T-01…T-10 in `DEVELOPMENT-PLAN.md`; what changed on top of `0.2.18-agent.0`:

- **T-01** a pinned `defaultLevel` / fixed `subagentEffort` is a per-turn
  projection only — the step runs at the mapped level, the native selection is
  never written, and nothing is restored at `turn/end` (zero `model/selection`
  events, zero `select()` calls).
- **T-02** the capture cache is keyed by the RAW source selection it was planned
  from, so a newer native pick inside the step wins and is not overwritten; the
  persisted decision witness now explains a concrete selection only while the
  native option is still the Auto sentinel (a replacement generation's concrete
  effort is a native manual fact). `state.lastDurable` is gone.
- **T-03** delegation inheritance is classified against the parent era frozen at
  `agent/created`: a manual pick or pinned default at that instant makes the
  child's seed native, and a later Auto era never reclassifies it. Custom-model
  fill warns and skips when `resolveModelInfo` answers `null`/`undefined`
  (missing metadata is not an empty reasoning list); the settings document is
  untouched on a guess.
- **T-04** an explicit `allowedEfforts` list filters the FINAL advertised
  selector ids in both loops; `allowMax:false` + `maxFallback` keeps its
  rank-ceiling meaning. `normalizeEfforts` gives leading/trailing unknown ids
  fractional ranks (strict total order, no clamped ties).
- **T-05** brief accounting: a claim matching a brief the projection already
  holds claims that brief instead of adding volume, per-turn claims are lists
  (multiline briefs keep boundaries), and `session.surface.replaceGeneration`
  rebuilds origin/seen/ring/error/brief state in one step.
- **T-06** a finished stored session's folded anchors are cached without a time
  limit and dropped when the session becomes live again; failures keep the 5 s
  backoff and the 64-entry LRU/single-flight read.
- **T-07 / T-08** trajectory state is per conversation root (unknown ownership
  omits), styles are reference-counted across generations, and the boundary chip
  follows native button keyboard semantics.
- **T-09** the CI pack gate inspects the real `pnpm pack` tarball for every
  manifest-promised file.

Accepted residue (not a defect, do not re-open without a producer decision):

- The delegation era is only frozen when this controller observes
  `agent/created`; a child created before the plugin loaded falls back to the
  contiguous-era scan of the parent's decision log.
- `normalizeEfforts` keeps at most `7 + (count−1)` for an all-unknown advertised
  vector (documented behaviour since 0.2.16, pinned by tests).
- The legacy 0.2.1 loop still writes `model/selection` via `markAutoPending` and
  the manual restoration path; only the 0.2.2 loop is projection-only.

## 0.2.18-agent.0 — synchronous current-selection Auto (LANDED)

Delivered 2026-11-16 (test baseline 320/320). What shipped on top of the
decisions below:

- `lib/turn-auto.js` now wraps each agent's public `model.current()`; inside an
  active turn the wrapper returns the effort planned for THIS step, while the
  durable session selection stays the logical `Auto`. No per-step
  `agent.model.select()` write remains.
- `turn/end` restores the durable `Auto` only when the native selection still
  equals the capture the turn planned from — a user pick made after the step
  wins, and a disposed plugin never writes. **Historical: superseded by
  0.2.18-agent.2, where scheduled modern Auto performs no turn-end write.**
- Capability warm-up moved to `agent/created` plus a fire-and-forget resolve
  from the claimed plan; `current()`/`claimed` still peek synchronously, so a
  cold cache omits the effort instead of awaiting.
- Evidence/config hardening: strict fractional rank order, whole-group vector
  parsing with named warnings, English stems, resumed tool-result exclusion,
  subagent bump gating, decision-store row/prototype validation.
- Client: one AbortController per read (badge, config, trajectory polling),
  HMR-safe style ownership, and a Tab-focusable boundary chip with
  Enter/Space parity.
- Version governance moved to the `X.X.X-agent.X` line; CI now builds, diffs
  the shipped bundle, checks packed artifacts, and runs with a 15-minute
  timeout and `contents: read`.

Maintainer decisions recorded 2026-11-16:

- **G-01 / D selected:** on DSH 0.2.2, wrap each agent's `model.current()` and
  synchronously resolve a raw logical Auto selection into that step's concrete
  effort. Do not modify the host and do not append per-step `model/selection`
  writes. The wrapper is capture-scoped: outside an active turn, `current()` still
  returns the native logical selection so configuration restoration cannot pin a
  temporary concrete effort. Request headers and decision
  records carry the actual concrete effort. The former step/end preselection
  route is retired after its replacement passes the full continuous-step,
  takeover, disposal and third-party-wrapper matrix; the only `turn/end` write
  that survives is the guarded restore of the durable intent described above
  (one microtask after the turn closes, skipped when the native selection moved).
- **G-02 / native global memory selected:** DSH 0.2.2-rc.3 natively saves and
  restores the latest provider/model/reasoningEffort selection, including the
  plugin-advertised `auto` ID. F-06 is frozen: no plugin preference store,
  `rememberLastEffort` option, or per-provider+model map. Only native-restored
  Auto/concrete compatibility remains in scope.
- **Cold capability warm-up remains:** `current()` must stay synchronous, so
  capability resolution still uses the existing cache plus earlier fire-and-forget
  warm-up; a cold miss fails safe rather than awaiting in the capture path.

The exact implementation tasks and acceptance gates are in
`DEVELOPMENT-PLAN.md`; that document is now a historical record of the batch.

## 0.2.17-rc.1 — dual-loop Auto (F-01/F-02, LANDED)

0.2.2 captures each step's model selection BEFORE `agent/pre-step` and rejects an
`agent/request` handler that returns a different effort, so the 0.2.1 rewrite
cannot schedule there. Delivered:

- **Contract gate:** `getDshRuntimeVersion()` from the public
  `@deepseek-ai/dsh-app-boot` selects the loop from an allowlist
  (`0.2.1-rc.2`/`0.2.1-rc.5` legacy, `0.2.2-alpha.2`/`0.2.2-rc.3` modern);
  unknown builds refuse to load. `engines.dsh`/peers narrowed to
  `>=0.2.0-rc.1 <0.2.3-0` as an install envelope.
- **Modern scheduling:** synchronous `agent.model.select()` in
  `agent/inbox/claimed` (before the capture), preselection after `step/end`,
  logical-Auto restoration at `turn/end`, provenance-gated echos, and a
  fail-closed pre-step when the host exposes no `select()`.
- **Disposal safety:** a disposed plugin records nothing and appends nothing,
  even when the request was already in flight.

Post-release finding (supersedes the earlier “one-step delay” interpretation):
0.2.2 appends `step/end` from inside the session publish, and a session may not
append while publishing. More importantly, the next step can capture
`model.current()` synchronously before that append returns and before a microtask
retry runs. The old preselection therefore misses the immediate continuation;
the original two-await harness produced a false green. This is a defect in the
plugin's scheduling route, not an accepted host limitation. The next batch
replaces it with the synchronous current-selection resolver described above.

Follow-up (resolved in 0.2.17-agent.1): the very first turn after a host restart
/ plugin enable used to be stripped because `agent/inbox/claimed` must not await
capability resolution. The cache is now warmed on `agent/created` and by a
fire-and-forget resolve from the claimed plan, so the first Auto turn schedules
normally; a genuinely cold miss still omits safely. Real-machine evidence for
both behaviours is in `MAINTAINER-TESTS.md` §5.

## 0.2.16-rc.2 — projection telemetry contract (LANDED)

Read-only diagnosis of the 0.2.16 data pass found one confirmed bug and one
unproven gap:

- **Confirmed:** `sessionTokensOf()` used the wrong field names; the host
  `tokenUsage` totals are `uncachedInputTokens/outputTokens/cacheReadTokens/
  cacheWriteTokens`, so every total was 0 and `sessionTokenBudget` could never
  fire. Fixed with tests using the real schema.
- **Unproven:** `todoBump=0/430` in the 7-day study, but the only
  projection-enabled 0.2.16 todo transition had no same-turn following request;
  no valid trigger sample existed. The todo comparison logic is unchanged.
- **Hardening:** projection access is now resolved per collect instead of
  frozen at apply. Decision records carry availability/count/transition
  diagnostics to make the next study conclusive.

No routing-policy change; `sessionTokenBudget` stays 0 by default.

## 0.2.16-rc.1 — integer rank routing (LANDED)

The four origin classes are now anchors on an integer rank ladder, not the
effort ladder itself. Default anchors remain low/low/high/max, but evidence
moves one rank at a time; `allowedEfforts` is the global final-id allow-list and
`effortFallback` is `nearest-up`/`up`/`down`. `allowMax`/`maxFallback` migrate to
a final ceiling and remain deprecated compatibility keys.

**Shadow result (566 real rc.5 decisions, default config):** 183 targets changed
(32.3%). Old low/high/max distribution 236/243/87 became minimal 2 / low 203 /
medium 66 / high 178 / xhigh 95 / max 22. Final effort distribution is NOT
reconstructable from the logs because advertised vocabularies were not recorded.
Before changing any evidence threshold, collect post-release records with
`targetRank`, `mapping`, and `effort` together.

**Open:** `gzipSync` remains a synchronous event-loop cost on large results (see
the rc.5 section); integer drift does not change that. The deferred ramp and
dictionary shadow work still runs on real data, not in the same release as this
engine change.

## 0.2.15-rc.5 — rc.4 review fixes (LANDED)

The rc.4 audit's high/medium findings are fixed and covered by the regression
suite: parallel tool results share one assistant-call bucket; the Auto sentinel
is excluded from concrete mapping and stripped on every fail-open path; manual
off poison provenance survives the 20-decision ring and clears with the shape;
transient capability failures are retried; removed adapters are released on
churn; long-window repeat keys retain only a SHA-256 digest; and the Badge no
longer displays a target tier as the running effort. Test baseline 194/194.

**Still open:** `gzipSync` on large tool results is synchronous. A byte cap is
simple but changes the volume channel's semantics; async zlib preserves values
but needs an ordered collect design. Do not fold either into a pure refactor.

## Settled by 0.2.8 (the drift engine)

- **R5 (subagent routing) — IMPLEMENTED (0.2.15-rc.1).** The producer's ruling
  was that a parent on Auto gives its children Auto (scheduled from their own
  spawn brief) while a parent on a concrete level gives them that level
  verbatim. The R5 section records the provenance rule, the live evidence and
  the accepted residuals.
- **R6 (restart replay pollution) — mitigated.** Resumed tasks now resume
  with the warm-up EXPIRED, and the error window is the `shortWindow`
  parameter (default 6) instead of a flat 32-bucket window, so the
  replayed-stale-escalation blast radius is much smaller; the residual (a
  replayed error still weighs 1 on its first bucket) self-heals within
  `shortWindow` new steps. See the R6 section.
- **Audit R4.2 (repeat threshold validity) — re-anchored.** Repeat/error
  rungs are now freshness-aware (`decayThreshold`): N events reach their
  rung at full weight only when fresh. The validity question itself moves
  to the decision log's `weightedErrors`/`weightedRepeats` fields.
- **Audit R4.3 (volume ladder recalibration) — transformed.** The two-rung
  log ladders became user-tunable LINEAR ramps (`briefRamp`/`toolRamp`)
  over gzip-discounted effective tokens; the log keeps raw + discounted
  pairs so the next calibration cycle can set rungs from data. That
  calibration has NOT been run yet — see "Deferred calibration" below.

## R1 — Tool-call captions: retired from the chat flow (DONE, 0.2.1; revived as opt-in 0.2.7-rc.7)

**Status quo.** 0.1.x annotated every tool call in the chat flow with the
`provider/model · effort` the step ran with (client surface 3:
`src/client/annotations.ts` + the host-side `effortRouterRoute` projection in
`lib/route-projection.js`). In 0.2.0 field testing the captions did not render
at all — the registration seam (`uiConversation.events.register` +
`conversation.chat.node`) apparently no longer anchors the rows, and nobody
missed them.

**Decision (maintainer, 0.2.1).** The captions are NOT wanted back in the chat
flow — keep the conversation clean.

**Decision reversed (maintainer, 0.2.7-rc.7).** As part of the
config-file-only options redesign, the surface came back as `chatAnnotate`
(DEFAULT OFF): the same event-view + `conversation.chat.node` seam, now fed by
the existing `effortRouterAnchors` session projection (no new host projection;
tool/call events anchor on the bare callId). The client reads the flag once at
load, so a toggle applies on page reload. **Open verification point:** the
0.2.0 field note said this seam rendered nothing. It was tested once around
0.2.7 and produced no rows. Static check 2026-10-18 against the running host
(0.2.1-rc.2): the `conversation.chat.node` slot DOES exist — 61 hits in
`dsh-client-ui-chat/lib/client.js`, and the registration shape this plugin uses
(`slots.inject` + `slots.register({ name, key, locale })`) matches the host's
own node views; `useProjection` is a `ChatView` prop. So the surface is
plausible and worth ONE manual look — it is not re-tested every release. If it
renders nothing, treat it as a host-seam question, not a plugin bug. Tracked in
`MAINTAINER-TESTS.md`, which is the running list of things only the maintainer
can confirm on a major upgrade.

**0.2.1 removal (superseded).** Removed the chat-annotation surface:
`annotations.ts`, surface 3 in `src/client/index.tsx`, the `.er-call*` styles,
the `annotation.default` locale keys, the host-side `effortRouterRoute`
projection + its registration (`lib/route-projection.js`), the
`dsh-client-ui-conversation` inject/peer entries, and the README bullets.
The per-step effort remains stamped on every `request/header` session event
(`config.reasoningEffort`), which is the event stream the trajectory view is
built from.

**Follow-up verification (maintainer, 2026-10-11):** the host's trajectory view
does NOT render `request/header` payloads — per-step effort is not visible
there. That is a host-side presentation gap (no plugin-side trace seam is
known); the plugin-side fallback is R4.

## R4 — Trajectory effort visibility (DONE, 0.2.1→0.2.2)

**Context.** R1 retired the chat-flow captions on the understanding that the
trajectory view would show per-step effort; the host renders `request/header`
payloads only inside the per-request inspector (请求计时 → 选项), not on the
default ledger rows (verified 2026-10-11).

**Implemented (0.2.2): trajectory hoisting, NOT a panel.** The maintainer
supplied community reference routes (2026-10-11); the plugin took the
`dsh-trajectory-zh` route — an assembly-layer client bundle + a
MutationObserver DOM projection on the native trajectory tab, touching no
host package and adding no view:

- Host: a new `effortRouterAnchors` session projection folds
  `request/header` + `assistant/message` (message.id) + `tool/call` (callId)
  into an anchor → provider/model/effort table (500/session cap), served on
  the existing read-only state route.
- Client: `src/client/trajectory.ts` watches the trajectory ledger and
  decorates rows keyed by `data-trajectory-row-key` (`tool\0call\0<callId>`
  for tool rows, the message recordId for assistant rows) with a compact
  `provider/model · effort` caption. Idempotent, debounced, no-op outside
  the trajectory tab or when `trajectoryAnnotate` is off.

Earlier panel-placement proposal (badge popup / dock card / settings
section): superseded — no new surface was needed after all.

## R2 — Poison detection: provenance-gated pin (DONE, 0.2.1)

**Problem.** The 0.2.0 continuity guard (`toolCallWithoutReasoning`) inferred
"this assistant turn ran with thinking off" from the ABSENCE of a reasoning
block on a tool-call message. That inference is unsound for routes that do
not persist reasoning blocks per step — and it fired on the common case:

- **Measured 2026-10-10** (session `eb12fb23`, kimi-K3 @ `low`, explicitly
  asked to think): turn 1 step 1 carried a 424-char reasoning block, step 2
  carried a tool call with NO reasoning block, step 3 reasoned again. Same
  model, same effort, thinking ON the whole time. The 0.2.0 rule read step 2
  as poison and would have pinned Auto to `off` forever. (deepseek-flash @
  `high` in the same session emitted a `reasoning(0)` empty block — presence,
  not content, is what the old heuristic read.)
- The strict-API problem the guard exists for is real on other models: on
  thinking-mode APIs that reject mixed histories, an actual off turn carrying
  a tool call does poison every later thinking-enabled request.

**Implemented design.** Shape is now only a SUSPECT fact, never a verdict:

1. `signals` exposes `offShapeHistory` — "a reasoning-less tool-call turn
   exists in history" (the payload shape a strict API would choke on).
2. The host pins `off` only when shape is backed by decision-store
   PROVENANCE: a recorded step in this session with `mode: 'manual'` and
   `effort: 'off'` (`storeProvenManualOff`). Auto never routes off (rule 4),
   so only an explicit human off pick can arm the pin; K3-style auto sessions
   never carry such a record and can never be pinned.
3. The pin bypasses hysteresis (a 0.2.0 bug routed the pin through
   `stabilizeEffort`, which held the previous thinking-on tier for `downAfter`
   steps — sending exactly the request the pin exists to prevent).
4. The pin still lifts on compaction (the shape flag is re-derived on
   projection shrink), and a new `poisonRecovery` switch (default on) lets
   users on provably non-strict routes disable it.

**Known residual (accepted, documented in code):** provenance does not tie the
manual-off STEP to the tool-call MESSAGE (at request time the step's own tool
calls do not exist yet). A manual off pick whose step made NO tool calls,
followed by auto routing on a K3-style model, still pins off until compaction
or manual override. Rare, reversible, and strictly better than the 0.2.0
false-positive-on-every-K3-tool-loop; refining it needs lazy
record↔message association and is not currently worth the plumbing.

## R3 — (done in the 0.2.0 review pass) README badge position

The READMEs said the composer badge sits right of the model selector; it
actually sits left. Doc-only fix, applied to `README.md` and `README.zh.md`
in the 0.2.0 review pass.

## R5 — Subagent auto-routing (IMPLEMENTED, 0.2.15-rc.1)

**Status.** Shipped. The producer's ruling — "parent on a manual level => child
inherits it; parent on Auto => child is auto-routed" — is what the
implementation does.

**How it decides (provenance, not inference).** The host gives a child its
parent's LATEST REQUEST HEADER (`provider` / `model` / `reasoningEffort`, i.e.
the level this plugin stamped there) and persists `parentSession`,
`origin: "subagent"` and `delegationDepth` on the child's session header —
verified in `dsh-subagent/lib/types/child-agent.js` and on a live child log. The
interceptor therefore classifies a concrete child seed against OUR OWN decision
log: when the parent's last recorded decision was `auto` or `subagent` and its
level and route match the seed, the seed is our inheritance and the child is
scheduled from its own spawn brief (origin classification + warm-up floor +
frugal subagent demotion). Everything else passes through verbatim: a manual
pick, a pinned `defaultLevel`, a seed that does not match the parent's record, a
missing parent record, and any inherited `off` (a lineage safety pin is never
re-enabled).

**Evidence.** Six unit tests in `test/index.smoke.test.mjs` cover both halves and
every conservative fallback. One live spawn on 0.2.15-rc.1 recorded
`mode: auto, effort: high, stepClass: engineering` with the reason
"subagent inherited the parent's scheduled level; scheduled from its own brief";
the inherited seed was `max`, so the level changed — proof it was re-decided, not
copied.

**Live matrix (0.2.15-rc.2, Web host, sessions created over the session-controller
RPC — both halves verified, not just unit-tested):**

- parent pinned `max` (manual) -> child `manual/max`: inherited verbatim.
- parent on Auto -> child `auto/high` with the reason "subagent inherited the
  parent's scheduled level; scheduled from its own brief".

**Non-blocking delegation (found and fixed in 0.2.15-rc.2).** 0.2.1's
`subagent` tool returns immediately, so the parent stamps its NEXT step — with a
possibly different level — before the child's first request arrives (measured:
parent `auto/high` then `auto/max`, child seed `high`, child recorded
`manual/high`). rc.1 compared the seed against the parent's NEWEST decision
only, so the comparison missed. The rule now requires the parent's newest
decision to be `auto`/`subagent` (i.e. the parent is on our schedule right now)
AND the seed to match ANY recent scheduled level on that route.

**Residual (accepted, 0.2.15-rc.2).**

- Provenance reads the decision store's last 20 entries per session / 200
  sessions; an aged-out or cross-host parent record degrades to "inherit
  verbatim" — the safe direction, never an override of a possible human pick.
- A child spawned with an explicit effort override (a level the parent never
  scheduled on that route) is passed through, not rescheduled: the rule only
  claims levels it can find in the parent's own log.
- `subagentPreferCheap` remains a fixed policy (subagents always read cheap).
  It was never a config key; expose it if the demotion ever needs an opt-out.

## R6 — Evidence-window pollution after a host restart (mitigated; residual accepted)

**Observation (evidence, 2026-10-13, pre-0.2.8 engine).** After a DSH restart
the in-memory per-agent signal state is empty; the first collect of a resumed
session replays the whole projection from watermark 0, folding historical tool
errors into the sliding window. A resumed session's first steps therefore
carry stale escalations (measured then: `windowErrors=5 → escalated on
evidence x2` on the first post-restart steps of session `53eaf0fb`, all from
pre-restart failures).

**Current shape (0.2.8+).** The window lengths are CONFIG PARAMETERS, not
constants: `shortWindow` (default 6) decay-weighted error buckets under
`errorDecay`, `longWindow` (default 32) for the volume channel, and
`warmUpSteps` (default 3) for the origin floor. Mitigations in place: a
resumed task opens with its warm-up EXPIRED, and the short window keeps only
`shortWindow` buckets instead of the old flat 32 — a replayed error reaches
one bucket, weighs 1, and ages out within `shortWindow` new steps. The
compaction channel's own scan reads `session.snapshotEvents()` and is skipped
whole while `compactionBump` is off (cleanup pass), which also bounds the
per-step cost of a long log.

**Residual (accepted).** A replayed error still weighs 1 in its first bucket,
so the first steps after a restart can sit one class high. Options if it ever
matters: persist the watermark with the decision store, or stamp evidence with
wall-clock age and discount old buckets.

**Further bounded in 0.2.15-rc.4.** The compaction scan now calls
`snapshotEvents(fromSeq)` with the session-seq watermark and reads only the
unseen suffix; the same watermark re-anchors on shrink, branch switch, and when
`compactionBump` is re-enabled.

## R7 — Arbitrary-N normalized routing (delivered in 0.2.19-agent.1)

The producer ruled that the highest advertised non-off effort is equivalent
across vendors: `max` on one model and `ultra` on another both occupy the top of
the same 0–6 continuous scale. More levels mean finer resolution, not a taller
ceiling. `N` unique non-off levels therefore map in advertised order to
`6/N, 12/N, …, 6`; `off`/`none` remain 0 and are excluded from every positive
Auto target. Evidence rung count, error cap, and model level count remain
independent. The default error cap stays 2 (configurable 1–6), volume ramps stay
unchanged during the observation cycle, and frugal remains −1.

Frugal composition is corrected with this work: origin + error/event channel +
volume channel − frugal is formed first, then route/allow-list ceilings and
warm-up are applied. This prevents an early ceiling clamp from consuming a high
rung before the later −1. `sessionTokenBudget` remains a soft frugal trigger, not
a guaranteed token hard limit; existing route and allow-list limits remain hard.

## R8 — Calibration and quality evidence (contract shipped in 0.2.19-agent.1; calibration still open)

The 2026-11-22 parameter report and 2026-11-23 continuous-strength report are
now complete. The latter covers 2,641 Auto decisions / 177 sessions / 50 parent
clusters with 99.89% replay agreement. It supports keeping current production
ramps unchanged: `[16000,64000]`, brief `[400,800]`, single-rung `[16000]`, and
larger `K/S` candidates are experiment-only. A zero hit in the current sample
is sample-specific equivalence, not proof that higher rungs can never help.
Dictionary D4 and compaction D5 are closed as non-defects; brief double counting
D1 is not reproduced in the current engine. Raw, unrounded weighted evidence is
still required so persisted telemetry can reproduce the original comparison.

Quality evaluation uses a prospective, pre-registered tool-error outcome rather
than the error feature that triggered escalation. Assignment is stable per parent
task before outcomes are observed; analysis is intention-to-treat over a fixed
forward window. No-tool cases are censored, and historical replay returns
`no-counterfactual` rather than a causal quality claim. Ordinary error rates are
compared within pre-registered model/task strata. A strictly `<0.05` difference
is the equivalence region; only with the registered posterior confidence may a
lower actual advertised effort win as equally safe. Severe failures and hard
constraint violations reject a candidate regardless of ordinary-error gains.
Beta-binomial comparison, candidate search, and threshold calibration stay in
offline tooling; the production scheduler does not learn or switch itself.

Local quality observations are bounded, schema-whitelisted, and content-free.
They are separate from the UI/provenance store's 20 decisions × 200 sessions.
Public or redacted export remains a separate approval (F-12).

**Status of the measurement half (0.2.19-agent.1):** the contract, the local
store, the offline posterior comparison and the CLI are implemented and tested;
`qualityMode` defaults to `off`. What remains is a real, attention-worthy A/B
run (or a prospective observation cycle) whose data can actually move a
calibration decision — no default ramp changes are proposed until then.

## Decided — custom-model ownership and capability source (2026-11-23)

- Keep F-03's existing ownership rule: fill only plugin-owned `base` rows, never
  modify `user`/`override` rows. Base+user overlap without efforts must produce
  one diagnostic and zero user-owned writes; this is a diagnostic completeness
  fix, not an expansion of write permission.
- Keep F-05's host-contract rule: trust the advertised effort list and its
  order. Do not maintain a model-name knowledge base and do not use network
  lookups to guess capabilities. Unknown vendor ids remain valid selector ids,
  subject to the final advertised intersection.

## Maintainer-only UI gate

`chatAnnotate` still has only a static host-seam check (2026-10-18); it is
default-off and should be looked at once during the next major version or a
related host-slot change. It is not a per-release development task. The new
rc.4 trajectory generation/cleanup behaviour is exercised by Web automation,
but visual capsule placement remains the producer's final acceptance item.
