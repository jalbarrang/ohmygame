import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { Cause, Effect, Exit } from "effect";
import { SettingsWrites } from "./settings-writes.js";
import type { MinimaxProviderId } from "./minimax-models.js";

interface StoredMinimaxSettings extends Record<string, unknown> {
  version: 1;
  cnApiKey?: string;
  globalApiKey?: string;
}

const KEY_FIELDS = {
  "minimax-video-cn": "cnApiKey",
  "minimax-video-global": "globalApiKey",
} as const satisfies Record<MinimaxProviderId, keyof StoredMinimaxSettings>;

export class MinimaxSettingsStore {
  readonly #filePath: string;
  #settings: StoredMinimaxSettings = { version: 1 };
  #unreadable = false;

  constructor(
    dataDirectory: string,
    private readonly writes = new SettingsWrites(),
  ) {
    this.#filePath = path.join(dataDirectory, "minimax.json");
  }

  load(): Effect.Effect<void> {
    return this.writes.run(this, this.#load());
  }

  #load(): Effect.Effect<void> {
    return Effect.gen({ self: this }, function* () {
      this.#unreadable = true;
      const exit = yield* Effect.exit(
        Effect.gen({ self: this }, function* () {
          const parsed: unknown = JSON.parse(
            yield* Effect.promise(() => readFile(this.#filePath, "utf8")),
          );
          if (
            !parsed ||
            typeof parsed !== "object" ||
            Array.isArray(parsed) ||
            (parsed as Record<string, unknown>).version !== 1
          )
            throw new Error(`Invalid Minimax settings: ${this.#filePath}`);
          const stored = parsed as StoredMinimaxSettings;
          for (const field of Object.values(KEY_FIELDS))
            if (stored[field] !== undefined && typeof stored[field] !== "string")
              throw new Error(`Invalid Minimax settings: ${this.#filePath}`);
          this.#settings = stored;
        }),
      );
      if (Exit.isFailure(exit)) {
        const cause = Cause.squash(exit.cause) as NodeJS.ErrnoException;
        if (cause?.code !== "ENOENT") return yield* Effect.failCause(exit.cause);
        this.#settings = { version: 1 };
      }
      this.#unreadable = false;
    });
  }

  get(providerId: MinimaxProviderId): { configured: boolean } {
    return { configured: Boolean(this.key(providerId)) };
  }

  key(providerId: MinimaxProviderId): string | undefined {
    const value = this.#settings[KEY_FIELDS[providerId]];
    return typeof value === "string" ? value : undefined;
  }

  update(
    providerId: MinimaxProviderId,
    value: string,
  ): Effect.Effect<{ configured: boolean }> {
    return Effect.suspend(() => {
      const normalized = value.trim();
      if (!normalized || !/^[\x21-\x7E]+$/.test(normalized))
        throw new Error("API key must contain only printable ASCII characters");
      return Effect.map(
        this.#mutate(
          Effect.gen({ self: this }, function* () {
            const next = {
              ...this.#settings,
              [KEY_FIELDS[providerId]]: normalized,
            };
            yield* this.#persist(next);
            this.#settings = next;
          }),
        ),
        () => this.get(providerId),
      );
    });
  }

  clear(providerId: MinimaxProviderId): Effect.Effect<void> {
    return this.#mutate(
      Effect.gen({ self: this }, function* () {
        const next = { ...this.#settings };
        delete next[KEY_FIELDS[providerId]];
        if (Object.keys(next).every((field) => field === "version")) {
          yield* Effect.promise(() => rm(this.#filePath, { force: true }));
        } else {
          yield* this.#persist(next);
        }
        this.#settings = next;
      }),
    );
  }

  #mutate(operation: Effect.Effect<void>): Effect.Effect<void> {
    return this.writes.run(
      this,
      Effect.suspend(() => {
        if (this.#unreadable)
          throw new Error(
            "Minimax settings are unreadable; fix or update the file before changing settings",
          );
        return operation;
      }),
    );
  }

  #persist(settings: StoredMinimaxSettings): Effect.Effect<void> {
    return Effect.gen({ self: this }, function* () {
      yield* Effect.promise(() =>
        mkdir(path.dirname(this.#filePath), { recursive: true }),
      );
      const temporary = `${this.#filePath}.${process.pid}.${randomUUID()}.tmp`;
      // The temporary file is removed whether the write or the rename fails,
      // without masking the original failure.
      yield* Effect.scoped(
        Effect.gen({ self: this }, function* () {
          yield* Effect.acquireRelease(
            Effect.promise(() =>
              writeFile(temporary, `${JSON.stringify(settings)}\n`, {
                encoding: "utf8",
                mode: 0o600,
                flag: "wx",
              }),
            ),
            () => Effect.promise(() => rm(temporary, { force: true })),
          );
          yield* Effect.promise(() => rename(temporary, this.#filePath));
        }),
      );
    });
  }
}
