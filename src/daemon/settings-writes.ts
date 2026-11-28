import { Context, Effect, Semaphore } from "effect";

interface Owner {
  /** Stores whose operation is currently running; re-entering one is a bug. */
  active: Set<object>;
}

/** One daemon's settings owner. This does not lock other processes or synchronous readers. */
export class SettingsWrites {
  /** Top-level settings operations run one at a time, in invocation order. */
  readonly #lane = Semaphore.makeUnsafe(1);
  /** The owner of the operation the current fiber is part of, if any. */
  readonly #owner = Context.Reference<Owner | undefined>(
    "SettingsWritesOwner",
    { defaultValue: () => undefined },
  );

  /**
   * Load and mutate under the same owner, in invocation order. A store's effect
   * may yield another store (removing a provider also clears its credentials);
   * nested stores run inside the same owner rather than behind the lane.
   * Re-entering an active store is a programming error, not a second writer.
   *
   * Every nested write must be yielded within this fiber — a forked fiber
   * cannot see the owner and would wait behind the lane it holds.
   */
  run<A, E, R>(store: object, operation: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> {
    return Effect.flatMap(Effect.service(this.#owner), (owner) => {
      if (owner) return this.#enter(owner, store, operation);
      const fresh: Owner = { active: new Set() };
      return this.#lane.withPermits(1)(
        this.#enter(fresh, store, operation).pipe(
          Effect.provideService(this.#owner, fresh),
        ),
      );
    });
  }

  #enter<A, E, R>(
    owner: Owner,
    store: object,
    operation: Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E, R> {
    if (owner.active.has(store))
      return Effect.die(
        new Error("Settings store is already active in this operation"),
      );
    owner.active.add(store);
    return operation.pipe(
      Effect.ensuring(
        Effect.sync(() => {
          owner.active.delete(store);
        }),
      ),
    );
  }
}
