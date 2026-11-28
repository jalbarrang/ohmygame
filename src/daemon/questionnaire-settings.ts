import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { Data, Effect, Semaphore } from "effect";

/** Changing the questionnaire settings failed; the message is the route's 409 body. */
export class QuestionnaireSettingsError extends Data.TaggedError(
  "QuestionnaireSettingsError",
)<{
  readonly message: string;
}> {}

/** Seconds before accepting explicit recommendations; zero means manual answers. */
export class QuestionnaireSettingsStore {
  #seconds = 0;
  #problem?: string;
  #loaded?: Promise<void>;
  /** Settings writes run one at a time. */
  readonly #writes = Semaphore.makeUnsafe(1);
  readonly #file: string;

  constructor(directory: string) {
    this.#file = path.join(directory, "questionnaire-settings.json");
  }

  get seconds(): number {
    return this.#seconds;
  }

  get(): Effect.Effect<{ delaySeconds: number; problem?: string }> {
    return Effect.flatMap(
      Effect.promise(() => (this.#loaded ??= this.#load())),
      () =>
        Effect.sync(() => ({
          delaySeconds: this.#seconds,
          ...(this.#problem ? { problem: this.#problem } : {}),
        })),
    );
  }

  set(
    delaySeconds: number,
  ): Effect.Effect<{ delaySeconds: number }, QuestionnaireSettingsError> {
    return this.#writes.withPermits(1)(
      Effect.gen({ self: this }, function* () {
        yield* this.get();
        if (this.#problem)
          return yield* Effect.fail(
            new QuestionnaireSettingsError({ message: this.#problem }),
          );
        if (![0, 60, 180, 300].includes(delaySeconds))
          return yield* Effect.fail(
            new QuestionnaireSettingsError({ message: "Invalid question timeout" }),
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
                  JSON.stringify({ version: 1, delaySeconds }) + "\n",
                  { mode: 0o600, flag: "wx" },
                ),
              ),
              () => Effect.promise(() => rm(temporary, { force: true })),
            );
            yield* Effect.promise(() => rename(temporary, this.#file));
          }),
        );
        this.#seconds = delaySeconds;
        return { delaySeconds };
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
        ![0, 60, 180, 300].includes(stored.delaySeconds as number) ||
        Object.keys(stored).some(
          (key) => !["version", "delaySeconds"].includes(key),
        )
      )
        throw new Error("Unsupported settings");
      this.#seconds = stored.delaySeconds as number;
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code === "ENOENT") {
        this.#seconds = 180;
      } else {
        this.#problem =
          "Question settings cannot be read. Fix or remove questionnaire-settings.json before changing them.";
      }
    }
  }
}
