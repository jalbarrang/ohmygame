import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { Cause, Effect, Exit, Semaphore } from "effect";

interface StoredEndpointSettings {
  version: 1;
  baseUrl: string;
}

export class ModelEndpointSettingsStore {
  readonly #filePath: string;
  /** Endpoint settings writes run one at a time. */
  readonly #writes = Semaphore.makeUnsafe(1);
  #baseUrl: string | undefined;

  constructor(
    dataDirectory: string,
    fileName: string,
    readonly defaultBaseUrl: string,
    private readonly label: string,
  ) {
    this.#filePath = path.join(dataDirectory, fileName);
  }

  load(): Effect.Effect<void> {
    return Effect.gen({ self: this }, function* () {
      const exit = yield* Effect.exit(
        Effect.gen({ self: this }, function* () {
          const parsed = JSON.parse(
            yield* Effect.promise(() => readFile(this.#filePath, "utf8")),
          ) as unknown;
          if (!this.#isStoredSettings(parsed))
            throw new Error(
              `Invalid ${this.label} endpoint settings: ${this.#filePath}`,
            );
          this.#baseUrl = parsed.baseUrl;
        }),
      );
      if (Exit.isFailure(exit)) {
        const cause = Cause.squash(exit.cause) as NodeJS.ErrnoException;
        if (cause?.code !== "ENOENT") yield* Effect.failCause(exit.cause);
      }
    });
  }

  get(): { baseUrl: string } {
    return { baseUrl: this.#baseUrl ?? this.defaultBaseUrl };
  }

  override(): string | undefined {
    return this.#baseUrl;
  }

  update(value: string): Effect.Effect<{ baseUrl: string }> {
    return this.#writes.withPermits(1)(
      Effect.gen({ self: this }, function* () {
        const baseUrl = this.#normalizedBaseUrl(value);
        if (baseUrl === this.defaultBaseUrl) {
          yield* Effect.promise(() => rm(this.#filePath, { force: true }));
          this.#baseUrl = undefined;
          return this.get();
        }
        const next: StoredEndpointSettings = { version: 1, baseUrl };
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
                writeFile(temporary, `${JSON.stringify(next, null, 2)}\n`, {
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
        this.#baseUrl = baseUrl;
        return this.get();
      }),
    );
  }

  #normalizedBaseUrl(value: string): string {
    let url: URL;
    try {
      url = new URL(value.trim());
    } catch {
      throw new Error(`${this.label} Base URL is not valid`);
    }
    if (
      !/^https?:$/.test(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    ) {
      throw new Error(`${this.label} Base URL is not valid`);
    }
    return url.toString().replace(/\/$/, "");
  }

  #isStoredSettings(value: unknown): value is StoredEndpointSettings {
    if (!value || typeof value !== "object" || Array.isArray(value))
      return false;
    const settings = value as Record<string, unknown>;
    if (settings.version !== 1 || typeof settings.baseUrl !== "string")
      return false;
    try {
      return this.#normalizedBaseUrl(settings.baseUrl) !== this.defaultBaseUrl;
    } catch {
      return false;
    }
  }
}
