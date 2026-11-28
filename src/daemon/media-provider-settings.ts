import { mkdir, readFile, rm, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { Cause, Effect, Exit, Semaphore } from "effect";
import type { Native3DProviderId } from "../shared/model3d-presets.js";

export class MediaProviderKeyStore {
  readonly #filePath: string;
  #apiKey: string | undefined;
  /** Key writes run one at a time. */
  readonly #writes = Semaphore.makeUnsafe(1);

  constructor(
    dataDirectory: string,
    providerId: Native3DProviderId,
    private readonly providerName: string,
  ) {
    this.#filePath = path.join(dataDirectory, `${providerId}.json`);
  }

  load(): Effect.Effect<void> {
    return Effect.gen({ self: this }, function* () {
      const exit = yield* Effect.exit(
        Effect.gen({ self: this }, function* () {
          const value = JSON.parse(
            yield* Effect.promise(() => readFile(this.#filePath, "utf8")),
          ) as {
            version?: unknown;
            apiKey?: unknown;
          };
          this.#apiKey =
            value.version === 1 && typeof value.apiKey === "string"
              ? value.apiKey
              : undefined;
        }),
      );
      if (Exit.isFailure(exit)) {
        const cause = Cause.squash(exit.cause) as NodeJS.ErrnoException;
        if (cause?.code !== "ENOENT") yield* Effect.failCause(exit.cause);
      }
    });
  }

  get(): { configured: boolean } {
    return { configured: Boolean(this.#apiKey) };
  }

  key(): string | undefined {
    return this.#apiKey;
  }

  update(apiKey: string): Effect.Effect<{ configured: boolean }> {
    return this.#writes.withPermits(1)(
      Effect.gen({ self: this }, function* () {
        const value = apiKey.trim();
        if (!value || !/^[\x21-\x7E]+$/.test(value))
          throw new Error(`${this.providerName} API key is invalid`);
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
                writeFile(
                  temporary,
                  `${JSON.stringify({ version: 1, apiKey: value })}\n`,
                  { encoding: "utf8", mode: 0o600, flag: "wx" },
                ),
              ),
              () => Effect.promise(() => rm(temporary, { force: true })),
            );
            yield* Effect.promise(() => rename(temporary, this.#filePath));
          }),
        );
        this.#apiKey = value;
        return this.get();
      }),
    );
  }

  clear(): Effect.Effect<void> {
    return this.#writes.withPermits(1)(
      Effect.gen({ self: this }, function* () {
        yield* Effect.promise(() => rm(this.#filePath, { force: true }));
        this.#apiKey = undefined;
      }),
    );
  }
}
