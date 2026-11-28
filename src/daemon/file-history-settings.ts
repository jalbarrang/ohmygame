import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { Data, Effect, Semaphore } from "effect";

/** Changing the file history settings failed; the message is the route's 409 body. */
export class FileHistorySettingsError extends Data.TaggedError(
  "FileHistorySettingsError",
)<{
  readonly message: string;
}> {}

/** The ages, in days, after which the file history can be cleared automatically; 0 keeps it. */
export const FILE_HISTORY_AUTO_CLEAR_DAYS = [0, 7, 30, 90, 365] as const;

/**
 * After how many days every project's file history is cleared automatically,
 * with its prune. Zero, the default, keeps it until the user clears it.
 */
export class FileHistorySettingsStore {
  #days = 0;
  #problem?: string;
  #loaded?: Promise<void>;
  /** Settings writes run one at a time. */
  readonly #writes = Semaphore.makeUnsafe(1);
  readonly #file: string;

  constructor(directory: string) {
    this.#file = path.join(directory, "file-history-settings.json");
  }

  get(): Effect.Effect<{ autoClearDays: number; problem?: string }> {
    return Effect.flatMap(
      Effect.promise(() => (this.#loaded ??= this.#load())),
      () =>
        Effect.sync(() => ({
          autoClearDays: this.#days,
          ...(this.#problem ? { problem: this.#problem } : {}),
        })),
    );
  }

  set(
    autoClearDays: number,
  ): Effect.Effect<{ autoClearDays: number }, FileHistorySettingsError> {
    return this.#writes.withPermits(1)(
      Effect.gen({ self: this }, function* () {
        yield* this.get();
        if (this.#problem)
          return yield* Effect.fail(
            new FileHistorySettingsError({ message: this.#problem }),
          );
        if (!allowed(autoClearDays))
          return yield* Effect.fail(
            new FileHistorySettingsError({
              message: "Invalid file history age",
            }),
          );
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
                writeFile(
                  temporary,
                  JSON.stringify({ version: 1, autoClearDays }) + "\n",
                  { mode: 0o600, flag: "wx" },
                ),
              ),
              () => Effect.promise(() => rm(temporary, { force: true })),
            );
            yield* Effect.promise(() => rename(temporary, this.#file));
          }),
        );
        this.#days = autoClearDays;
        return { autoClearDays };
      }),
    );
  }

  async #load(): Promise<void> {
    try {
      const stored = JSON.parse(await readFile(this.#file, "utf8")) as Record<
        string,
        unknown
      >;
      if (
        stored.version !== 1 ||
        !allowed(stored.autoClearDays) ||
        Object.keys(stored).some(
          (key) => !["version", "autoClearDays"].includes(key),
        )
      )
        throw new Error("Unsupported settings");
      this.#days = stored.autoClearDays;
    } catch (cause) {
      // Settings that cannot be read clear nothing, and are left as they are.
      this.#days = 0;
      if ((cause as NodeJS.ErrnoException).code !== "ENOENT")
        this.#problem =
          "File history settings cannot be read. Fix or remove file-history-settings.json before changing them.";
    }
  }
}

function allowed(days: unknown): days is number {
  return (FILE_HISTORY_AUTO_CLEAR_DAYS as readonly unknown[]).includes(days);
}
