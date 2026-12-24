import { spawn } from "node:child_process";
import os from "node:os";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Predicate from "effect/Predicate";
import path from "pathe";
import type {
  CoordinatorServices,
  KeySourceImpl,
  ProfileBackend,
  SourceOptions,
} from "../Contributions.ts";
import { UserFacingError } from "../UserFacingError.ts";
import { writeFileAtomic } from "../Util/AtomicFile.ts";
import { isCoordinator } from "../Util/GlobalInstall.ts";
import { PlatformServices } from "../Util/PlatformServices.ts";
import { globalDirPath, PROFILE_NAME_PATTERN, rootDir } from "./Paths.ts";
import { decodeKey, encodeKey } from "./Seal.ts";

/** A key source and its options, as `config.json` names it. */
export type KeySpec = { readonly source: string } & SourceOptions;

/**
 * Where profile keys live and where profiles are stored, from
 * `~/.alchemy/config.json`:
 *
 * ```json
 * {
 *   "profiles": {
 *     "key": { "source": "auto" },
 *     "keys": { "work": { "source": "command", "command": "op read op://Private/alchemy-work/key" } },
 *     "store": { "backend": "file" }
 *   }
 * }
 * ```
 *
 * Every profile has its own key. `key` is where a profile's key lives
 * unless `keys` names a place for that profile; it defaults to `auto`: the
 * OS keyring when there is one, otherwise `~/.alchemy/keys/<profile>.key`.
 * Profiles are stored under `~/.alchemy` unless `store` names a backend.
 * Only the coordinator reads this file.
 */
export interface ProfilesConfig {
  readonly key: KeySpec;
  readonly keys: Readonly<Record<string, KeySpec>>;
  readonly store: { readonly backend: string } & SourceOptions;
}

export class KeySourceError extends Data.TaggedError("KeySourceError")<{
  readonly message: string;
  readonly cause?: unknown;
}> {
  readonly [UserFacingError] = true;
}

export const configPath = (root: string) => path.join(root, "config.json");
/** Where the `file` source keeps a profile's key. */
export const keyFilePath = (root: string, profile: string) =>
  path.join(root, "keys", `${profile}.key`);

const DEFAULT_CONFIG: ProfilesConfig = {
  key: { source: "auto" },
  keys: {},
  store: { backend: "file" },
};

/** Where `profile`'s key lives: its own entry in `keys`, or the default. */
export const keySpecFor = (config: ProfilesConfig, profile: string): KeySpec =>
  config.keys[profile] ?? config.key;

/** The whole of `config.json`, so a write keeps keys other than `profiles`. */
const readConfigFile = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const file = configPath(yield* rootDir);
  const text = yield* fs
    .readFileString(file)
    .pipe(Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed(undefined)));
  if (text === undefined) return {} as Record<string, unknown>;
  const parsed = yield* Effect.try({
    try: (): unknown => JSON.parse(text),
    catch: (cause) => new KeySourceError({ message: `Invalid JSON in ${file}`, cause }),
  });
  if (!Predicate.isObject(parsed)) {
    return yield* new KeySourceError({ message: `${file} must hold a JSON object.` });
  }
  return parsed as Record<string, unknown>;
});

export const readConfig = Effect.gen(function* () {
  const file = yield* readConfigFile;
  const profiles = Predicate.isObject(file.profiles)
    ? (file.profiles as Record<string, unknown>)
    : {};
  const key = Predicate.isObject(profiles.key) ? profiles.key : {};
  const keys = Predicate.isObject(profiles.keys) ? profiles.keys : {};
  const store = Predicate.isObject(profiles.store) ? profiles.store : {};
  const config: ProfilesConfig = {
    key: {
      ...key,
      source: typeof key.source === "string" ? key.source : DEFAULT_CONFIG.key.source,
    },
    keys: Object.fromEntries(
      Object.entries(keys).flatMap(([profile, spec]) =>
        Predicate.isObject(spec) && typeof spec.source === "string"
          ? [[profile, { ...spec, source: spec.source }]]
          : [],
      ),
    ),
    store: {
      ...store,
      backend: typeof store.backend === "string" ? store.backend : DEFAULT_CONFIG.store.backend,
    },
  };
  return config;
});

export const writeConfig = (update: Partial<ProfilesConfig>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const file = yield* readConfigFile;
    const current = yield* readConfig;
    const next = { ...file, profiles: { ...current, ...update } };
    const root = yield* rootDir;
    yield* fs.makeDirectory(root, { recursive: true });
    yield* writeFileAtomic(fs, configPath(root), `${JSON.stringify(next, null, 2)}\n`, 0o600).pipe(
      Effect.mapError(
        (cause) => new KeySourceError({ message: `Could not write ${configPath(root)}`, cause }),
      ),
    );
  });

/** Run a program, capturing its output. `input` is written to its stdin. */
export const run = (
  command: string,
  args: ReadonlyArray<string>,
  options: { readonly input?: string; readonly shell?: boolean } = {},
) =>
  Effect.callback<
    { readonly code: number; readonly stdout: string; readonly stderr: string },
    KeySourceError
  >((resume) => {
    const child = spawn(command, [...args], {
      shell: options.shell ?? false,
      stdio: ["pipe", "pipe", "pipe"],
      // Passed explicitly: Bun otherwise uses the environment it started with.
      // oxlint-disable-next-line node/no-process-env -- the program gets the whole environment
      env: process.env,
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", (cause) =>
      resume(Effect.fail(new KeySourceError({ message: `Could not run ${command}`, cause }))),
    );
    child.on("close", (code) => resume(Effect.succeed({ code: code ?? 1, stdout, stderr })));
    // A program that exits without reading its input closes the pipe first.
    child.stdin.on("error", () => {});
    child.stdin.end(options.input ?? "");
    return Effect.sync(() => child.kill());
  });

const fail = (message: string, cause?: unknown) =>
  Effect.fail(new KeySourceError({ message, cause }));

/** The profile a source is asked about, which every call passes. */
/**
 * The profile a source is called for. Checked here, at the boundary, because
 * the name becomes a file name and part of a shell command.
 */
const profileOf = (options: SourceOptions) =>
  typeof options.profile !== "string" || options.profile === ""
    ? fail("A key source was called without a profile.")
    : PROFILE_NAME_PATTERN.test(options.profile)
      ? Effect.succeed(options.profile)
      : fail(`'${options.profile}' is not a valid profile name.`);

/** `~/.alchemy/keys/<profile>.key`, readable only by you. */
const fileSource: KeySourceImpl = {
  read: (options) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const text = yield* fs
        .readFileString(keyFilePath(yield* rootDir, yield* profileOf(options)))
        .pipe(Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed(undefined)));
      return text === undefined ? undefined : yield* decodeKey(text);
    }),
  write: (key, options) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const file = keyFilePath(yield* rootDir, yield* profileOf(options));
      yield* fs.makeDirectory(path.dirname(file), { recursive: true });
      yield* fs.chmod(path.dirname(file), 0o700);
      yield* writeFileAtomic(fs, file, `${encodeKey(key)}\n`, 0o600);
    }),
  remove: (options) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      yield* fs.remove(keyFilePath(yield* rootDir, yield* profileOf(options)), { force: true });
    }),
};

const KEYRING_SERVICE = "alchemy";
/**
 * One keyring entry per profile and home, so two `ALCHEMY_HOME`s never
 * share (and overwrite) one key.
 */
const keyringAccount = (options: SourceOptions) =>
  Effect.gen(function* () {
    return `profile:${yield* profileOf(options)}:${yield* rootDir}`;
  });

/**
 * The OS keyring: the macOS keychain (`security`) or the Secret Service on
 * Linux (`secret-tool`, from libsecret).
 */
const keyringSource: KeySourceImpl = {
  read: (options) =>
    Effect.gen(function* () {
      const account = yield* keyringAccount(options);
      if (process.platform === "darwin") {
        const result = yield* run("security", [
          "find-generic-password",
          "-s",
          KEYRING_SERVICE,
          "-a",
          account,
          "-w",
        ]);
        // 44: errSecItemNotFound.
        if (result.code === 44) return undefined;
        if (result.code !== 0) return yield* fail(`security failed: ${result.stderr.trim()}`);
        return yield* decodeKey(result.stdout);
      }
      if (process.platform === "linux") {
        const result = yield* run("secret-tool", [
          "lookup",
          "service",
          KEYRING_SERVICE,
          "account",
          account,
        ]);
        if (result.code === 0 && result.stdout.trim() !== "")
          return yield* decodeKey(result.stdout);
        // `lookup` exits 1 with no output when nothing matches; anything on
        // stderr (no D-Bus, a locked collection) means it could not tell.
        if (result.code === 1 && result.stdout === "" && result.stderr.trim() === "") {
          return undefined;
        }
        return yield* fail(`secret-tool failed: ${result.stderr.trim() || `exit ${result.code}`}`);
      }
      return yield* fail(`The keyring key source does not support ${process.platform} yet.`);
    }),
  write: (key, options) =>
    Effect.gen(function* () {
      const account = yield* keyringAccount(options);
      const hex = encodeKey(key);
      if (process.platform === "darwin") {
        // Through `security -i`'s stdin, so the key never shows up in `ps`.
        const quote = (value: string) =>
          `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
        const result = yield* run("security", ["-i"], {
          input:
            `add-generic-password -U -s ${quote(KEYRING_SERVICE)} -a ${quote(account)} ` +
            `-l ${quote("alchemy profile key")} -w ${hex}\n`,
        });
        // `security -i` can exit 0 when the command inside it failed; every
        // caller reads the key back, which catches that.
        if (result.code !== 0) return yield* fail(`security failed: ${result.stderr.trim()}`);
        return;
      }
      if (process.platform === "linux") {
        const result = yield* run(
          "secret-tool",
          ["store", "--label=alchemy profile key", "service", KEYRING_SERVICE, "account", account],
          { input: hex },
        );
        if (result.code !== 0) return yield* fail(`secret-tool failed: ${result.stderr.trim()}`);
        return;
      }
      return yield* fail(`The keyring key source does not support ${process.platform} yet.`);
    }),
  remove: (options) =>
    Effect.gen(function* () {
      const account = yield* keyringAccount(options);
      if (process.platform === "darwin") {
        const result = yield* run("security", [
          "delete-generic-password",
          "-s",
          KEYRING_SERVICE,
          "-a",
          account,
        ]);
        if (result.code !== 0 && result.code !== 44) {
          return yield* fail(`security failed: ${result.stderr.trim()}`);
        }
        return;
      }
      if (process.platform === "linux") {
        const result = yield* run("secret-tool", [
          "clear",
          "service",
          KEYRING_SERVICE,
          "account",
          account,
        ]);
        if (result.code !== 0) return yield* fail(`secret-tool failed: ${result.stderr.trim()}`);
      }
    }),
};

/**
 * Whether `auto` uses the keyring: only for the default home, `~/.alchemy`.
 * A home set with `ALCHEMY_HOME` (tests, sandboxes, a cache in CI) keeps
 * its keys inside it, so deleting the home leaves nothing behind.
 */
export const keyringByDefault = Effect.gen(function* () {
  const home = yield* Effect.sync(() => os.homedir());
  return (yield* rootDir) === path.resolve(home, ".alchemy");
});

/**
 * The OS keyring when this machine has one, otherwise the key file. A key
 * is looked for in the file first, then the keyring; a new key goes to the
 * keyring if it answers, and to the file if it doesn't (no keyring, no
 * D-Bus session, an unsupported OS).
 */
const autoSource: KeySourceImpl = {
  read: (options) =>
    Effect.gen(function* () {
      const file = yield* fileSource.read(options);
      if (file !== undefined || !(yield* keyringByDefault)) return file;
      // A keyring that can't be reached holds no key as far as `auto` can
      // tell. The vault still refuses to make a new key while documents
      // sealed with the old one exist.
      return yield* keyringSource
        .read(options)
        .pipe(Effect.catchTag("KeySourceError", () => Effect.succeed(undefined)));
    }),
  write: (key, options) =>
    Effect.gen(function* () {
      if (!(yield* keyringByDefault)) return yield* fileSource.write!(key, options);
      const reachable = yield* keyringSource.read(options).pipe(
        Effect.as(true),
        Effect.catchTag("KeySourceError", () => Effect.succeed(false)),
      );
      if (reachable) {
        const written = yield* Effect.result(keyringSource.write!(key, options));
        if (written._tag === "Success") {
          const stored = yield* keyringSource
            .read(options)
            .pipe(Effect.catchTag("KeySourceError", () => Effect.succeed(undefined)));
          if (stored !== undefined && Buffer.compare(stored, key) === 0) return;
        }
      }
      yield* fileSource.write!(key, options);
    }),
  remove: (options) =>
    Effect.gen(function* () {
      yield* fileSource.remove!(options);
      if (!(yield* keyringByDefault)) return;
      yield* keyringSource.remove!(options).pipe(
        Effect.catchTag("KeySourceError", () => Effect.void),
      );
    }),
};

/**
 * The output of a shell command, e.g. `op read op://Private/alchemy-{profile}/key`;
 * `{profile}` is replaced with the profile's name. Read-only: put the key
 * there yourself (`alchemy profile key export`).
 */
const commandSource: KeySourceImpl = {
  read: (options) =>
    Effect.gen(function* () {
      const template = options.command;
      if (typeof template !== "string" || template === "") {
        return yield* fail(
          `The command key source needs a "command" in ${configPath(yield* rootDir)}.`,
        );
      }
      // Profile names are letters, digits, `.`, `_` and `-`: safe in a shell.
      const command = template.replaceAll("{profile}", yield* profileOf(options));
      const result = yield* run(command, [], { shell: true });
      if (result.code !== 0) {
        return yield* fail(
          `\`${command}\` exited with ${result.code}: ${result.stderr.trim() || "no output"}`,
        );
      }
      if (result.stdout.trim() === "") {
        return yield* fail(`\`${command}\` printed no key.`);
      }
      return yield* decodeKey(result.stdout);
    }),
};

export const BUILTIN_KEY_SOURCES: Readonly<
  Record<string, { readonly description: string; readonly impl: KeySourceImpl }>
> = {
  auto: {
    description: "the OS keyring when there is one, otherwise ~/.alchemy/keys",
    impl: autoSource,
  },
  file: { description: "~/.alchemy/keys/<profile>.key, readable only by you", impl: fileSource },
  keyring: {
    description: "the OS keyring (macOS keychain, Linux Secret Service)",
    impl: keyringSource,
  },
  command: {
    description: "the output of a command, e.g. `op read op://…/{profile}`",
    impl: commandSource,
  },
};

const coordinatorServices = Layer.mergeAll(PlatformServices, FetchHttpClient.layer);

/**
 * The plugins the coordinator loads key sources and backends from: the
 * global install's, or in a checkout of alchemy, the monorepo's.
 */
const coordinatorContributions = Effect.gen(function* () {
  const Contributions = yield* Effect.promise(() => import("../Contributions.ts"));
  const root = yield* rootDir;
  return yield* Contributions.load(isCoordinator(root) ? globalDirPath(root) : undefined).pipe(
    Effect.provide(PlatformServices),
  );
});

/** Every key source, built in or contributed, by name. */
export const keySources = Effect.gen(function* () {
  const sources = new Map<
    string,
    { readonly description: string; readonly load: Effect.Effect<KeySourceImpl, KeySourceError> }
  >();
  for (const [name, { description, impl }] of Object.entries(BUILTIN_KEY_SOURCES)) {
    sources.set(name, { description, load: Effect.succeed(impl) });
  }
  const providers = yield* coordinatorContributions.pipe(
    Effect.catch((error) => Effect.as(Effect.logWarning(error.message), [])),
  );
  for (const provider of providers) {
    for (const [name, source] of Object.entries(provider.keySources ?? {})) {
      if (sources.has(name)) {
        yield* Effect.logWarning(
          `Skipping ${provider.name}'s key source ${name}: the name is taken`,
        );
        continue;
      }
      sources.set(name, {
        description: source.description,
        load: source.load.pipe(
          Effect.mapError((cause) => new KeySourceError({ message: cause.message, cause })),
        ),
      });
    }
  }
  return sources;
});

/** Every contributed profile backend, by name. `file` is built in. */
export const profileBackends = Effect.gen(function* () {
  const backends = new Map<string, ProfileBackend>();
  const providers = yield* coordinatorContributions.pipe(
    Effect.catch((error) => Effect.as(Effect.logWarning(error.message), [])),
  );
  for (const provider of providers) {
    for (const [name, backend] of Object.entries(provider.profileBackends ?? {})) {
      if (name === "file" || backends.has(name)) continue;
      backends.set(name, backend);
    }
  }
  return backends;
});

/** A key source's implementation, run under the coordinator's services. */
export const openKeySource = (name: string) =>
  Effect.gen(function* () {
    const source = (yield* keySources).get(name);
    if (source === undefined) {
      return yield* new KeySourceError({
        message:
          `The key source '${name}' is not installed. ` +
          `Install the plugin that provides it with \`alchemy plugin add <package>\`.`,
      });
    }
    const impl = yield* source.load;
    const provide = <A, E>(effect: Effect.Effect<A, E, CoordinatorServices>) =>
      effect.pipe(
        Effect.provide(coordinatorServices),
        Effect.mapError((cause) =>
          cause instanceof KeySourceError
            ? cause
            : new KeySourceError({
                message: `Key source '${name}': ${
                  Predicate.hasProperty(cause, "message") ? String(cause.message) : String(cause)
                }`,
                cause,
              }),
        ),
      );
    return {
      name,
      writable: impl.write !== undefined,
      read: (options: SourceOptions) => provide(impl.read(options)),
      write: (key: Uint8Array, options: SourceOptions) =>
        impl.write === undefined
          ? fail(`The key source '${name}' is read-only.`)
          : provide(impl.write(key, options)),
      remove: (options: SourceOptions) =>
        impl.remove === undefined ? Effect.void : provide(impl.remove(options)),
    };
  });

export { coordinatorServices };
