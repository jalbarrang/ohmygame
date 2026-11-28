import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { Cause, Effect, Exit, Semaphore } from "effect";

interface Settings {
  version: 1;
  apiKey?: string;
}

/** Credentials for ElevenLabs are local daemon state, never canvas data. */
export class ElevenLabsSettingsStore {
  #settings: Settings = { version: 1 };
  /** Settings writes run one at a time. */
  readonly #writes = Semaphore.makeUnsafe(1);
  readonly #file: string;
  constructor(directory: string) {
    this.#file = path.join(directory, "elevenlabs.json");
  }
  load(): Effect.Effect<void> {
    return Effect.gen({ self: this }, function* () {
      const exit = yield* Effect.exit(
        Effect.gen({ self: this }, function* () {
          const value = JSON.parse(
            yield* Effect.promise(() => readFile(this.#file, "utf8")),
          ) as Settings;
          if (
            value.version === 1 &&
            (value.apiKey === undefined || typeof value.apiKey === "string")
          )
            this.#settings = value;
          else throw new Error("Invalid ElevenLabs settings");
        }),
      );
      if (Exit.isFailure(exit)) {
        const cause = Cause.squash(exit.cause) as NodeJS.ErrnoException;
        if (cause?.code !== "ENOENT") yield* Effect.failCause(exit.cause);
      }
    });
  }
  key(): string | undefined {
    return this.#settings.apiKey;
  }
  get(): { configured: boolean } {
    return { configured: Boolean(this.key()) };
  }
  update(value: { apiKey: string }): Effect.Effect<{ configured: boolean }> {
    return this.#writes.withPermits(1)(
      Effect.gen({ self: this }, function* () {
        const apiKey = value.apiKey.trim();
        if (!apiKey || !/^[\x21-\x7E]+$/.test(apiKey))
          throw new Error("ElevenLabs API key is invalid");
        const next: Settings = { version: 1, apiKey };
        yield* Effect.promise(() =>
          mkdir(path.dirname(this.#file), { recursive: true }),
        );
        const temporary = `${this.#file}.${randomUUID()}.tmp`;
        // The temporary file is removed whether the write or the rename fails,
        // without masking the original failure.
        yield* Effect.scoped(
          Effect.gen({ self: this }, function* () {
            yield* Effect.acquireRelease(
              Effect.promise(() =>
                writeFile(temporary, `${JSON.stringify(next)}\n`, {
                  encoding: "utf8",
                  mode: 0o600,
                  flag: "wx",
                }),
              ),
              () => Effect.promise(() => rm(temporary, { force: true })),
            );
            yield* Effect.promise(() => rename(temporary, this.#file));
          }),
        );
        this.#settings = next;
        return this.get();
      }),
    );
  }
  clear(): Effect.Effect<void> {
    return this.#writes.withPermits(1)(
      Effect.gen({ self: this }, function* () {
        yield* Effect.promise(() => rm(this.#file, { force: true }));
        this.#settings = { version: 1 };
      }),
    );
  }
}
