import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { Data, Effect, Semaphore } from "effect";
import {
  DefaultPackageManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";

/** Where Pi's own CLI keeps its settings, extensions and packages. */
export const USER_PI_AGENT_DIRECTORY = path.join(os.homedir(), ".pi", "agent");

/** Changing the setting failed; the message is the route's 409 body. */
export class PiUserExtensionsError extends Data.TaggedError(
  "PiUserExtensionsError",
)<{
  readonly message: string;
}> {}

/**
 * Whether OhMyGame's built-in Pi also loads the extensions of the person's own
 * Pi install. Off by default: those extensions run inside the daemon with full
 * access to the computer.
 */
export class PiUserExtensionsStore {
  #enabled = false;
  #problem?: string;
  #loaded?: Promise<void>;
  /** Settings writes run one at a time. */
  readonly #writes = Semaphore.makeUnsafe(1);
  readonly #file: string;

  constructor(
    directory: string,
    readonly userAgentDirectory = USER_PI_AGENT_DIRECTORY,
  ) {
    this.#file = path.join(directory, "pi-user-extensions.json");
  }

  get(): Effect.Effect<{
    enabled: boolean;
    directory: string;
    problem?: string;
  }> {
    return Effect.flatMap(
      Effect.promise(() => (this.#loaded ??= this.#load())),
      () =>
        Effect.sync(() => ({
          enabled: this.#enabled,
          directory: this.userAgentDirectory,
          ...(this.#problem ? { problem: this.#problem } : {}),
        })),
    );
  }

  set(
    enabled: boolean,
  ): Effect.Effect<{ enabled: boolean }, PiUserExtensionsError> {
    return this.#writes.withPermits(1)(
      Effect.gen({ self: this }, function* () {
        yield* this.get();
        if (this.#problem)
          return yield* Effect.fail(
            new PiUserExtensionsError({ message: this.#problem }),
          );
        yield* Effect.promise(() =>
          mkdir(path.dirname(this.#file), { recursive: true }),
        );
        const temporary = `${this.#file}.${randomUUID()}.tmp`;
        // The temporary file is removed whether the write or the rename fails.
        yield* Effect.scoped(
          Effect.gen({ self: this }, function* () {
            yield* Effect.acquireRelease(
              Effect.promise(() =>
                writeFile(
                  temporary,
                  JSON.stringify({ version: 1, enabled }) + "\n",
                  { mode: 0o600, flag: "wx" },
                ),
              ),
              () => Effect.promise(() => rm(temporary, { force: true })),
            );
            yield* Effect.promise(() => rename(temporary, this.#file));
          }),
        );
        this.#enabled = enabled;
        return { enabled };
      }),
    );
  }

  /**
   * The extension files a new Pi session should add, or none while the setting
   * is off. `appAgentDirectory` is OhMyGame's own Pi folder, never loaded twice.
   */
  async extensionPaths(appAgentDirectory: string): Promise<string[]> {
    const { enabled } = await Effect.runPromise(this.get());
    if (
      !enabled ||
      path.resolve(appAgentDirectory) === path.resolve(this.userAgentDirectory)
    )
      return [];
    return resolveUserPiExtensions(this.userAgentDirectory);
  }

  async #load(): Promise<void> {
    try {
      const stored = JSON.parse(await readFile(this.#file, "utf8")) as Record<
        string,
        unknown
      >;
      if (
        stored.version !== 1 ||
        typeof stored.enabled !== "boolean" ||
        Object.keys(stored).some((key) => !["version", "enabled"].includes(key))
      )
        throw new Error("Unsupported settings");
      this.#enabled = stored.enabled;
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code !== "ENOENT")
        this.#problem =
          "The Pi extensions setting cannot be read. Fix or remove pi-user-extensions.json before changing it.";
    }
  }
}

/**
 * The extensions Pi's own CLI would load from `agentDirectory`: its
 * `extensions/` folder, top-level `extensions` entries and `packages`, with
 * `-` exclusions applied. Packages that are not installed there are skipped,
 * never installed. Pi's built-in extensions are left to OhMyGame's session.
 */
export async function resolveUserPiExtensions(
  agentDirectory: string,
): Promise<string[]> {
  if (!existsSync(agentDirectory)) return [];
  const settings = SettingsManager.create(agentDirectory, agentDirectory);
  const packages = new DefaultPackageManager({
    cwd: agentDirectory,
    agentDir: agentDirectory,
    // Only the person's global settings; nothing here is ever written back.
    settingsManager: SettingsManager.inMemory(settings.getGlobalSettings()),
  });
  const resolved = await packages.resolve(async () => "skip");
  return resolved.extensions
    .filter(
      (extension) =>
        extension.enabled && extension.metadata.source !== "builtin",
    )
    .map((extension) => extension.path);
}
