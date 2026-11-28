# Effect-TS in the daemon

The daemon runs on the [Effect](https://effect.website) library (v4) for the
parts where it genuinely improves reliability: serialization, resource
lifecycles, polling, typed errors, and process boot. Plain `async/await`
stays where a flow is single-shot or where the runtime SDK owns the control
flow — Effect around those would be ceremony, not safety.

This guide maps the patterns the codebase uses, so a change follows the same
shape. The library's own docs explain the primitives; this page is about
where each one lives here and why.

## Where Effect runs

| Area                               | Entry points                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Daemon boot and shutdown           | `src/daemon/server.ts` — one fiber with finalizers for profile ownership and the Fastify app; signals interrupt it and the observer maps the exit to a process code.                                                                                                                                                                                                                                                                    |
| Settings and credentials stores    | `src/daemon/*-settings.ts`, `src/daemon/network-settings.ts`, `src/daemon/connections.ts`, `src/daemon/plugin-configuration.ts`, `src/daemon/plugin-values.ts` — every store's writes go through a `Semaphore` lane with `acquireRelease` atomic temp-file writes. |
| Cross-store settings coordination | `src/daemon/settings-writes.ts` — the per-fiber owner (`Context.Reference`) that lets a store's operation yield another store's writes without deadlocking on the lane.                                                                                                                               |
| Vendor polling                     | `src/daemon/video-generation.ts` (`pollVideoResult`), used by `provider-videos.ts`, `seedance-provider.ts`, `minimax-provider.ts`; `src/daemon/preview.ts` for preview-server readiness.                                                                                                                                                                             |
| Serialization lanes                | Everywhere a `.then()` promise chain used to serialize writes: asset library, plugin packages, sources, the media journal, thumbnails, grants, approvals, MCP operations, agent conversation mutations (`src/daemon/agent.ts`).                                                                        |

## Patterns

**A serialization lane.** A `Semaphore.makeUnsafe(1)` class field replaces a
`#queue: Promise<unknown> = Promise.resolve()` chain. `withPermits(1)` gives
every caller a turn in order, and a failure no longer needs `.catch(() => {})`
stitching to keep the chain alive.

```ts
readonly #writes = Semaphore.makeUnsafe(1);

save(value: string): Effect.Effect<void> {
  return this.#writes.withPermits(1)(
    Effect.gen({ self: this }, function* () {
      /* ... */
    }),
  );
}
```

Keyed lanes (per conversation, per workspace, per MCP server) keep a
`Map<string, Semaphore.Semaphore>` and delete the entry when the tracked
settle removes the key.

**An atomic file write.** Unique temporary name, `wx` flag, and a release
that removes the temporary whether the write or the rename fails — without
masking the original failure, which a bare `finally { await rm(...) }` can do.

```ts
yield* Effect.scoped(
  Effect.gen({ self: this }, function* () {
    yield* Effect.acquireRelease(
      Effect.promise(() => writeFile(temporary, contents, { mode: 0o600, flag: "wx" })),
      () => Effect.promise(() => rm(temporary, { force: true })),
    );
    yield* Effect.promise(() => rename(temporary, this.#filePath));
  }),
);
```

**A read with a default.** ENOENT keeps the defaults; anything else fails the
boot or surfaces as a store problem. `Effect.exit` plus a `Cause.squash` code
check is the standard shape — see any store's `load()`.

**A polling loop.** `pollVideoResult` bounds the whole wait (`Effect.timeout`
mapping to the exact 504 error) while a step effect returns `"pending"` to
continue. Callers still pass an `AbortSignal`; `signal.throwIfAborted()` stays
inside the loop.

**Cross-store writes under one owner.** `SettingsWrites.run(store, effect)`
runs top-level operations behind the lane but lets a store's operation yield
another store directly — the owner travels on the fiber. This is why provider
removal (which clears several stores' credentials inside one operation) is
one fiber in `provider-settings-routes.ts`. Never `Effect.runPromise` a
nested store call from inside another store's operation: the new fiber cannot
see the owner and would wait behind the lane it holds.

## Boundaries

- Routes run effects at the edge with `Effect.runPromise` (fire and await) or
  `Effect.runPromiseExit` + `Exit.match` when a failure maps to a status code
  and message. Service errors that routes already match with `instanceof`
  still work: squash the cause, then match.
- **Effects are awaitable in v4** — `await someEffect` resolves to an `Exit`
  instead of throwing, silently swallowing failures. Never `await` an effect;
  always `Effect.runPromise` it. When a method's return type changes from
  `Promise` to `Effect`, fix its call sites in the same change.
- `Effect.gen({ self: this }, function* () { ... })` binds `this`; there is
  no `self` variable. Narrowing of properties does not survive `yield*`, so
  copy to a `const` before yielding.
- Stores keep their `Promise`-typed surfaces when every caller is imperative
  (the video providers, the asset library); the machinery inside is what
  Effect owns. Convert a surface only with its callers in the same change.

## What stays imperative

Single-shot model calls and the runtime SDK's streaming
(`text-generation.ts`, `audio-generation.ts`), incremental file caching
(`usage-stats.ts`), and the agent turn loop's `AbortController` plumbing in
`agent.ts`: the control flow there is inherent, and wrapping it in Effect
would move code around without making it safer.
