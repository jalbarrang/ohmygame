import { randomUUID } from "node:crypto";
import {
  access,
  mkdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { fetch as networkFetch, type Dispatcher } from "undici/index.js";
import { Cause, Data, Effect, Exit } from "effect";
import {
  DEFAULT_NETWORK_SETTINGS,
  NETWORK_TEST_URL,
  type EffectiveNetworkProxy,
  type NetworkConnectionTest,
  type NetworkSettings,
  type NetworkSettingsState,
} from "../shared/network-settings.js";
import {
  createNetworkDispatcher,
  normalizeProxyUrl,
  proxyUrlsFromEnvironment,
  publicNetworkProxy,
  resolveNetworkProxy,
} from "./proxy.js";

/** Validation failure; the message is what the settings routes return as a 400 body. */
export class InvalidSettings extends Data.TaggedError("InvalidSettings")<{
  readonly message: string;
}> {}

/** The settings file could not be loaded; the cause is carried for logging. */
export class SettingsLoadError extends Data.TaggedError("SettingsLoadError")<{
  readonly cause: unknown;
}> {}

/** Reading or applying settings before `load` finished. */
export class SettingsNotLoaded extends Data.TaggedError("SettingsNotLoaded")<{}> {}

export type NetworkSettingsError =
  | InvalidSettings
  | SettingsLoadError
  | SettingsNotLoaded;

/** The user-facing text for a failed settings operation, whatever it failed with. */
export function networkSettingsErrorMessage(
  cause: Cause.Cause<NetworkSettingsError>,
): string {
  const error = Cause.squash(cause);
  return error instanceof Error ? error.message : String(error);
}

/**
 * Validates external network settings input. Fails with `InvalidSettings`
 * instead of throwing; the draft of an inactive manual URL is discarded.
 */
export function normalizeNetworkSettings(
  input: unknown,
): Effect.Effect<NetworkSettings, InvalidSettings> {
  return Effect.suspend(() => {
    const invalid = (message: string) =>
      Effect.fail(new InvalidSettings({ message }));
    if (!input || typeof input !== "object" || Array.isArray(input))
      return invalid("Invalid network settings");
    const value = input as Partial<NetworkSettings>;
    if (
      !["auto", "manual", "direct"].includes(value.mode ?? "") ||
      typeof value.proxyUrl !== "string" ||
      typeof value.noProxy !== "string"
    )
      return invalid("Invalid network settings");
    if (value.proxyUrl.length > 2_000 || value.noProxy.length > 4_000)
      return invalid("Network settings are too long");
    let proxyUrl = "";
    if (value.proxyUrl.trim()) {
      if (value.mode === "manual") {
        try {
          proxyUrl = normalizeProxyUrl(value.proxyUrl);
        } catch (error) {
          return invalid(
            error instanceof Error ? error.message : String(error),
          );
        }
      } else {
        try {
          proxyUrl = normalizeProxyUrl(value.proxyUrl);
        } catch {
          /* Discard an invalid inactive draft. */
        }
      }
    }
    if (value.mode === "manual" && !proxyUrl)
      return invalid("Enter a proxy URL for Manual proxy");
    const noProxy = [
      ...new Set(
        value.noProxy
          .split(",")
          .map((entry) => entry.trim())
          .filter(Boolean),
      ),
    ].join(",");
    if (/[\r\n;]/.test(noProxy))
      return invalid("Separate bypass hosts with commas");
    return Effect.succeed({
      mode: value.mode as NetworkSettings["mode"],
      proxyUrl,
      noProxy,
    });
  });
}

// Data an installation creates once it has been used; network settings are absent until saved.
const EXISTING_INSTALLATION_ENTRIES = [
  "projects",
  "pi-agent",
  "onboarding.json",
];

export class NetworkSettingsStore {
  readonly filePath: string;
  readonly #dataDirectory: string;
  #settings: NetworkSettings = { ...DEFAULT_NETWORK_SETTINGS };
  constructor(dataDirectory: string) {
    this.#dataDirectory = dataDirectory;
    this.filePath = path.join(dataDirectory, "network-settings.json");
  }

  load(): Effect.Effect<void, InvalidSettings> {
    const self = this;
    return Effect.gen(function* () {
      const exit = yield* Effect.exit(
        Effect.gen(function* () {
          const stored = JSON.parse(
            yield* Effect.promise(() => readFile(self.filePath, "utf8")),
          );
          if (stored.version !== 1)
            throw new Error("Unsupported network settings version");
          self.#settings = yield* normalizeNetworkSettings(stored);
        }),
      );
      if (Exit.isFailure(exit)) {
        const error = Cause.squash(exit.cause) as NodeJS.ErrnoException;
        if (error?.code !== "ENOENT") yield* Effect.failCause(exit.cause);
        yield* self.#initialize();
      }
    });
  }

  /**
   * Installations from before Direct became the default never saved a mode and
   * used Automatic. Keep that for them, and record the choice so later starts agree.
   */
  #initialize(): Effect.Effect<void, InvalidSettings> {
    const self = this;
    return Effect.gen(function* () {
      const existing = yield* Effect.promise(() =>
        Promise.all(
          EXISTING_INSTALLATION_ENTRIES.map((entry) =>
            access(path.join(self.#dataDirectory, entry)).then(
              () => true,
              () => false,
            ),
          ),
        ).then((results) => results.some(Boolean)),
      );
      const settings: NetworkSettings = existing
        ? { ...DEFAULT_NETWORK_SETTINGS, mode: "auto" }
        : { ...DEFAULT_NETWORK_SETTINGS };
      // An unwritable data directory still starts with the chosen mode.
      const update = yield* Effect.exit(self.update(settings));
      if (Exit.isFailure(update))
        yield* Effect.sync(() => {
          self.#settings = settings;
        });
    });
  }

  get(): NetworkSettings {
    return { ...this.#settings };
  }

  update(input: unknown): Effect.Effect<NetworkSettings, InvalidSettings> {
    const self = this;
    return Effect.gen(function* () {
      const settings = yield* normalizeNetworkSettings(input);
      yield* Effect.promise(() =>
        mkdir(path.dirname(self.filePath), { recursive: true }),
      );
      const temporary = `${self.filePath}.${randomUUID()}.tmp`;
      // The temporary file is removed whether the write or the rename fails,
      // without masking the original failure.
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* Effect.acquireRelease(
            Effect.promise(() =>
              writeFile(
                temporary,
                `${JSON.stringify({ version: 1, ...settings }, null, 2)}\n`,
                { mode: 0o600, flag: "wx" },
              ),
            ),
            () => Effect.promise(() => rm(temporary, { force: true })),
          );
          yield* Effect.promise(() => rename(temporary, self.filePath));
        }),
      );
      yield* Effect.sync(() => {
        self.#settings = settings;
      });
      return self.get();
    });
  }
}

export class NetworkSettingsService {
  readonly store: NetworkSettingsStore;
  readonly #environment: NodeJS.ProcessEnv;
  #systemProxy: string | undefined;
  #active: EffectiveNetworkProxy | undefined;
  #loading: Promise<Exit.Exit<void, InvalidSettings>> | undefined;

  constructor(
    dataDirectory: string,
    private readonly options: {
      environment?: NodeJS.ProcessEnv;
      initialSystemProxy?: string;
      resolveSystemProxy?: () => Promise<string>;
      request?: (
        url: string,
        dispatcher: Dispatcher,
      ) => Promise<{ status: number }>;
    } = {},
  ) {
    this.store = new NetworkSettingsStore(dataDirectory);
    this.#environment = { ...options.environment };
    this.#systemProxy = options.initialSystemProxy;
  }

  /**
   * Loads settings at most once per process: the started run is memoized, and
   * later callers re-raise its recorded outcome, failure included.
   */
  load(): Effect.Effect<void, InvalidSettings | SettingsLoadError> {
    return Effect.tryPromise({
      try: () =>
        (this.#loading ??= Effect.runPromiseExit(
          Effect.gen({ self: this }, function* () {
            yield* this.store.load();
            this.#active = resolveNetworkProxy(
              this.store.get(),
              this.#environment,
              this.#systemProxy,
            );
          }),
        )),
      catch: (cause) => new SettingsLoadError({ cause }),
    }).pipe(
      Effect.andThen((exit) => {
        if (Exit.isFailure(exit)) return Effect.failCause(exit.cause);
        return Effect.void;
      }),
    );
  }

  get(): Effect.Effect<NetworkSettingsState, SettingsNotLoaded> {
    return Effect.suspend(() => {
      if (!this.#active)
        return Effect.fail(new SettingsNotLoaded());
      const settings = this.store.get();
      const detected = resolveNetworkProxy(
        settings,
        this.#environment,
        this.#systemProxy,
      );
      return Effect.succeed({
        settings,
        active: publicNetworkProxy(this.#active),
        detected: publicNetworkProxy(detected),
        requiresRestart:
          detected.httpProxy !== this.#active.httpProxy ||
          detected.httpsProxy !== this.#active.httpsProxy ||
          detected.noProxy !== this.#active.noProxy,
        systemProxyAvailable: Boolean(this.options.resolveSystemProxy),
      });
    });
  }

  runtime(): Effect.Effect<EffectiveNetworkProxy, SettingsNotLoaded> {
    return Effect.suspend(() => {
      if (!this.#active) return Effect.fail(new SettingsNotLoaded());
      return Effect.succeed({ ...this.#active });
    });
  }

  update(
    input: unknown,
  ): Effect.Effect<NetworkSettingsState, NetworkSettingsError> {
    return Effect.gen({ self: this }, function* () {
      const settings = yield* normalizeNetworkSettings(input);
      if (
        settings.mode === "auto" &&
        this.store.get().mode !== "auto" &&
        !proxyUrlsFromEnvironment(this.#environment) &&
        this.options.resolveSystemProxy
      ) {
        this.#systemProxy = yield* Effect.promise(() =>
          this.options.resolveSystemProxy!(),
        );
      }
      resolveNetworkProxy(settings, this.#environment, this.#systemProxy);
      yield* this.store.update(settings);
      return yield* this.get();
    });
  }

  detect(): Effect.Effect<NetworkSettingsState, NetworkSettingsError> {
    return Effect.gen({ self: this }, function* () {
      if (
        this.store.get().mode === "auto" &&
        !proxyUrlsFromEnvironment(this.#environment) &&
        this.options.resolveSystemProxy
      ) {
        this.#systemProxy = yield* Effect.promise(() =>
          this.options.resolveSystemProxy!(),
        );
      }
      return yield* this.get();
    });
  }

  test(
    input: unknown,
  ): Effect.Effect<NetworkConnectionTest, InvalidSettings> {
    return Effect.gen({ self: this }, function* () {
      const settings = yield* normalizeNetworkSettings(input);
      const systemProxy =
        settings.mode === "auto" &&
        !proxyUrlsFromEnvironment(this.#environment) &&
        this.options.resolveSystemProxy
          ? yield* Effect.promise(() => this.options.resolveSystemProxy!())
          : this.#systemProxy;
      const route = resolveNetworkProxy(
        settings,
        this.#environment,
        systemProxy,
      );
      const started = Date.now();
      // The dispatcher is released whether the request succeeds, fails or is interrupted.
      return yield* Effect.scoped(
        Effect.gen({ self: this }, function* () {
          const dispatcher = yield* Effect.acquireRelease(
            Effect.sync(() => createNetworkDispatcher(route)),
            (connection) => Effect.promise(() => connection.destroy()),
          );
          const attempt = yield* Effect.exit(
            Effect.tryPromise({
              try: (): Promise<{ status: number }> =>
                (this.options.request ??
                  ((url: string, connection: Dispatcher) =>
                    networkFetch(url, {
                      method: "HEAD",
                      dispatcher: connection,
                      signal: AbortSignal.timeout(10_000),
                      redirect: "manual",
                    }).then(async (response) => {
                      await response.body?.cancel();
                      return response;
                    })))(NETWORK_TEST_URL, dispatcher),
              catch: (error) => error,
            }),
          );
          if (Exit.isSuccess(attempt))
            return {
              reachable: true,
              target: NETWORK_TEST_URL,
              route: publicNetworkProxy(route),
              statusCode: attempt.value.status,
              elapsedMs: Date.now() - started,
            } satisfies NetworkConnectionTest;
          return {
            reachable: false,
            target: NETWORK_TEST_URL,
            route: publicNetworkProxy(route),
            elapsedMs: Date.now() - started,
            error: connectionError(Cause.squash(attempt.cause)),
          } satisfies NetworkConnectionTest;
        }),
      );
    });
  }
}

function connectionError(error: unknown): string {
  const cause = error as {
    name?: string;
    code?: string;
    cause?: { code?: string };
  };
  const code = cause?.cause?.code ?? cause?.code;
  if (cause?.name === "TimeoutError" || code?.includes("TIMEOUT"))
    return "The connection timed out. Check the proxy and its routing rules.";
  if (code === "ECONNREFUSED")
    return "The connection was refused. Check that the proxy is running and its port is correct.";
  if (code === "ENOTFOUND" || code === "EAI_AGAIN")
    return "The hostname could not be resolved. Check the proxy address and DNS settings.";
  if (code?.includes("CERT") || code?.includes("TLS"))
    return "The TLS connection failed. Check the proxy and certificate settings.";
  return "Could not reach api.openai.com. Check the proxy connection and routing rules.";
}
