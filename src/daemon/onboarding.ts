import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { Cause, Effect, Exit, Semaphore } from "effect";
import {
  INITIAL_ONBOARDING_STATE,
  type OnboardingState,
  type UpdateOnboardingRequest,
} from "../shared/onboarding.js";

export class OnboardingStore {
  readonly #filePath: string;
  #state: OnboardingState = { ...INITIAL_ONBOARDING_STATE };
  #initialized = false;
  /** Onboarding writes run one at a time. */
  readonly #writes = Semaphore.makeUnsafe(1);

  constructor(dataDirectory: string) {
    this.#filePath = path.join(dataDirectory, "onboarding.json");
  }

  get initialized(): boolean {
    return this.#initialized;
  }

  load(): Effect.Effect<void> {
    return Effect.gen({ self: this }, function* () {
      const exit = yield* Effect.exit(
        Effect.gen({ self: this }, function* () {
          const value = JSON.parse(
            yield* Effect.promise(() => readFile(this.#filePath, "utf8")),
          );
          // compat: since beta.5.1, remove from beta.7 and 2026-12-03. The "media" step.
          // Setup's last step was "media" before it became "start".
          const step = value?.step === "media" ? "start" : value?.step;
          if (
            value?.version !== 1 ||
            !["pending", "completed", "skipped"].includes(value.status) ||
            !["welcome", "connect", "start"].includes(step)
          )
            throw new Error("Invalid onboarding state");
          this.#state = { version: 1, status: value.status, step };
          this.#initialized = true;
        }),
      );
      if (Exit.isFailure(exit)) {
        const cause = Cause.squash(exit.cause) as NodeJS.ErrnoException;
        if (cause?.code !== "ENOENT") yield* Effect.failCause(exit.cause);
      }
    });
  }

  get(): OnboardingState {
    return { ...this.#state };
  }

  update(input: UpdateOnboardingRequest): Effect.Effect<OnboardingState> {
    return this.#save(input, false);
  }

  initialize(input: UpdateOnboardingRequest): Effect.Effect<OnboardingState> {
    return this.#save(input, true);
  }

  #save(
    input: UpdateOnboardingRequest,
    onlyIfNew: boolean,
  ): Effect.Effect<OnboardingState> {
    return this.#writes.withPermits(1)(
      Effect.gen({ self: this }, function* () {
        if (onlyIfNew && this.#initialized) return this.get();
        const state: OnboardingState = { version: 1, ...input };
        yield* Effect.promise(() =>
          mkdir(path.dirname(this.#filePath), { recursive: true }),
        );
        const temporary = `${this.#filePath}.${randomUUID()}.tmp`;
        // The temporary file is removed whether the write or the rename fails,
        // without masking the original failure.
        yield* Effect.scoped(
          Effect.gen({ self: this }, function* () {
            yield* Effect.acquireRelease(
              Effect.promise(() =>
                writeFile(temporary, `${JSON.stringify(state, null, 2)}\n`, {
                  mode: 0o600,
                  flag: "wx",
                }),
              ),
              () => Effect.promise(() => rm(temporary, { force: true })),
            );
            yield* Effect.promise(() => rename(temporary, this.#filePath));
          }),
        );
        this.#state = state;
        this.#initialized = true;
        return this.get();
      }),
    );
  }
}
