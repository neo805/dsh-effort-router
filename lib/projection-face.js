/**
 * Host session-projections read face (T20).
 *
 * The public read shape changed between verified host builds:
 *
 *  - 0.2.2-rc.3 and earlier: the registry itself reads state —
 *    `stateOf(session, key)` for one projection, `cachedSnapshot(...)` for a
 *    warm multi-key view.
 *  - 0.2.2-rc.5: the registry owns NO read method. `register(definition)`
 *    resolves to a retained ProjectionHandle, and each session is read through
 *    `handle.stateOf(session)`; the registry keeps a scoped
 *    `snapshot(session, keys)` that returns `{ asOfSeq, values }`.
 *
 * Both faces are normalised HERE so no caller has to sniff the host build:
 * signals reads its three keys through one scoped snapshot, anchors read their
 * own projection state through the retained handle, and a host without either
 * read path degrades to "unavailable" rather than "empty".
 *
 * The snapshot call is synchronous on every verified build, so this module
 * never introduces a promise into the decision chain.
 */

/** Keys the effort decision reads. Fixed order: one snapshot, one cost. */
export const SIGNAL_KEYS = Object.freeze(['contextPressure', 'tokenUsage', 'todos'])

const isObject = (value) => value !== null && typeof value === 'object'

/**
 * Normalise a scoped snapshot result.
 * rc.5 returns `{ asOfSeq, values }`; a projection view that is not produced
 * yet is absent from `values`, which is how "unavailable" survives. Older and
 * test faces return a flat key map, so both shapes are accepted.
 * @returns {object|null} the per-key value map, or null when unreadable.
 */
export function snapshotValues(snapshot) {
  if (!isObject(snapshot)) return null
  if (isObject(snapshot.values)) return snapshot.values
  return snapshot
}

const isFace = (value) => isObject(value) && typeof value.readKeys === 'function'

/**
 * Wrap a `sessionProjections` service in the normalised read face.
 * @param {object|undefined|null} service
 * @returns {object|null} null when the host exposes no read path at all.
 */
export function createProjectionFace(service) {
  if (isFace(service)) return service
  if (!isObject(service)) return null
  const canSnapshot = typeof service.snapshot === 'function'
  const canStateOf = typeof service.stateOf === 'function'
  const canCached = typeof service.cachedSnapshot === 'function'
  // A registry may expose reads ONLY through the handle it hands back (the
  // rc.5 face), so a registration path is a read path too.
  const canRegister = typeof service.register === 'function'
  if (!canSnapshot && !canStateOf && !canCached && !canRegister) return null

  let handle = null
  let disposer = null
  let ready = null
  let registerError = null

  const handleStateOf = (session) => {
    if (!handle) return undefined
    if (typeof handle.stateOf === 'function') return handle.stateOf(session)
    if (typeof handle.readerFor === 'function') {
      const reader = handle.readerFor(session)
      return typeof reader === 'function' ? reader() : undefined
    }
    return undefined
  }

  return {
    service,
    /** True once a ProjectionHandle exists (rc.5) or the registry reads directly. */
    get ready() { return canStateOf || handle !== null },
    get handle() { return handle },
    get error() { return registerError },
    /** Resolves once the registration settled; never rejects. */
    async whenReady() {
      if (ready) await ready
      return canStateOf || handle !== null
    },
    /**
     * Register our projection definition. rc.5 resolves asynchronously to the
     * retained handle; older hosts return a disposer (or nothing). The handle
     * itself is owned by the host registry, so teardown only releases a plain
     * disposer function — never a handle's own `dispose()`.
     */
    register(definition) {
      let returned
      try {
        returned = service.register(definition)
      } catch (error) {
        registerError = error
        return undefined
      }
      if (returned && typeof returned.then === 'function') {
        ready = Promise.resolve(returned).then((resolved) => {
          handle = resolved || null
          return handle
        }, (error) => {
          registerError = error
          handle = null
          return null
        })
      } else if (typeof returned === 'function') {
        disposer = returned
      } else if (isObject(returned)) {
        handle = returned
      }
      return returned
    },
    dispose() {
      if (disposer) {
        try { disposer() } catch (_teardown) { /* best-effort */ }
        disposer = null
      }
    },
    /**
     * Read several keys through ONE scoped snapshot when the host has one.
     * Absent keys mean "unavailable" and are simply not present in the result.
     */
    readKeys(session, keys = SIGNAL_KEYS) {
      const out = {}
      if (canSnapshot) {
        const values = snapshotValues(service.snapshot(session, keys))
        if (values) {
          for (const key of keys) {
            const value = values[key]
            if (value !== undefined) out[key] = value
          }
        }
        return out
      }
      if (!canStateOf) return out
      for (const key of keys) {
        const value = service.stateOf(session, key)
        if (value !== undefined) out[key] = value
      }
      return out
    },
    /**
     * Read one projection's whole state.
     *
     * Order is "cheapest authoritative view first": rc.5 scoped snapshot, then
     * an rc.3 warm cache, then the retained handle (exactly the definition this
     * plugin registered), and only then the registry `stateOf` replay. Returns
     * undefined when the projection has produced no value yet.
     */
    readState(session, key) {
      if (canSnapshot) {
        const values = snapshotValues(service.snapshot(session, [key]))
        if (values && values[key] !== undefined) return values[key]
      }
      if (canCached) {
        const values = snapshotValues(service.cachedSnapshot(session, [key]))
        if (values && values[key] !== undefined) return values[key]
      }
      const own = handleStateOf(session)
      if (own !== undefined && own !== null) return own
      if (canStateOf) return service.stateOf(session, key)
      return undefined
    },
  }
}