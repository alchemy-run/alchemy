import { spawn, spawnSync } from "node:child_process";
import { Command, Flag } from "effect/cli";
import * as Argument from "effect/cli/Argument";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { serve } from "../../Auth/Coordinator.ts";
import {
  type KeySpec,
  keySources,
  keySpecFor,
  keyringByDefault,
  openKeySource,
  readConfig,
  writeConfig,
} from "../../Auth/KeySource.ts";
import { withLock } from "../../Auth/Lock.ts";
import { globalDirPath, PROFILE_NAME_PATTERN, rootDir } from "../../Auth/Paths.ts";
import { DEFAULT_PROFILE_NAME } from "../../Auth/Profile.ts";
import { importKey } from "../../Auth/Seal.ts";
import { KEY_LOCK, openCoordinatorVault, type Vault } from "../../Auth/Vault.ts";
import * as Contributions from "../../Contributions.ts";
import * as Interaction from "../../Interaction.ts";
import {
  coordinatorCli,
  globalDependencies,
  globalDir,
  installedVersion,
  installGlobal,
  BASE_PACKAGES,
  profileRole,
} from "../../Util/GlobalInstall.ts";
import { PlatformServices } from "../../Util/PlatformServices.ts";
import { setExitCode, UserInputError } from "./errors.ts";

/**
 * Run this command in the coordinator instead, when this is a project's copy
 * of alchemy: keys, plugins and the global install belong to the
 * coordinator. Its output and exit status are this command's.
 */
const inCoordinator = <A, E, R>(
  self: Effect.Effect<A, E, R>,
): Effect.Effect<A | void, E | UserInputError, R> =>
  Effect.gen(function* () {
    const home = yield* rootDir;
    if (profileRole(home) === "coordinator") return yield* self;
    if (installedVersion(home) === undefined) {
      const own = (yield* Effect.promise(() => import("../../../package.json"))).default as {
        version: string;
        peerDependencies?: Record<string, string>;
      };
      yield* Effect.try({
        try: () =>
          installGlobal({
            home,
            version: own.version,
            peers: own.peerDependencies ?? {},
            reason: "setup",
          }),
        catch: (cause) => new UserInputError({ message: String(cause) }),
      });
    }
    const code = yield* Effect.callback<number>((resume) => {
      const child = spawn(process.execPath, [coordinatorCli(home), ...process.argv.slice(2)], {
        cwd: globalDir(home),
        stdio: "inherit",
        // The home this copy read, absolute, since the child starts elsewhere.
        // oxlint-disable-next-line node/no-process-env -- the coordinator gets the whole environment
        env: { ...process.env, ALCHEMY_HOME: home },
      });
      child.on("error", () => resume(Effect.succeed(1)));
      child.on("close", (status) => resume(Effect.succeed(status ?? 1)));
    });
    if (code !== 0) yield* setExitCode(code);
  });

const serveCommand = Command.make(
  "serve",
  {
    stdio: Flag.Boolean("stdio").pipe(
      Flag.withDescription("Serve on stdin/stdout"),
      Flag.withDefault(false),
    ),
  },
  Effect.fn(function* ({ stdio }) {
    if (!stdio) {
      return yield* new UserInputError({ message: "Only `--stdio` is supported." });
    }
    yield* serve;
  }),
).pipe(Command.withDescription("Serve the global install's services to other copies of alchemy"));

/** `alchemy global serve --stdio`: what other copies start; not for people. */
export const globalCommand = Command.make("global").pipe(
  Command.withDescription("The global install's services (internal)"),
  Command.withSubcommands([serveCommand]),
  Command.unlisted,
);

const profileFlag = Flag.String("profile").pipe(
  Flag.withDescription("The profile whose key this is (default: every profile)"),
  Flag.optional,
  Flag.map(Option.getOrUndefined),
);

/** The coordinator's sealed vault, or a failure when the store isn't available. */
const openSealed = Effect.gen(function* () {
  const sealed = yield* openCoordinatorVault;
  if (!("key" in sealed)) {
    return yield* new UserInputError({ message: "The profile store is not available." });
  }
  return sealed;
});

/** Every profile with a directory in the store, under either root. */
const storedProfiles = (vault: Vault) =>
  Effect.gen(function* () {
    const names = new Set<string>();
    for (const root of ["profiles", "credentials"]) {
      for (const entry of yield* vault.list(root)) {
        // A directory that isn't a profile's name is not a profile.
        if (entry.kind === "directory" && PROFILE_NAME_PATTERN.test(entry.name)) {
          names.add(entry.name);
        }
      }
    }
    return [...names].sort();
  });

/** A profile's key source, opened, with the options every call takes. */
const sourceFor = (spec: KeySpec, profile: string) =>
  Effect.gen(function* () {
    if (!PROFILE_NAME_PATTERN.test(profile)) {
      return yield* new UserInputError({ message: `'${profile}' is not a valid profile name.` });
    }
    const { source, ...options } = spec;
    const impl = yield* openKeySource(source);
    const withProfile = { ...options, profile };
    return {
      name: source,
      writable: impl.writable,
      read: impl.read(withProfile),
      write: (key: Uint8Array) => impl.write(key, withProfile),
      remove: impl.remove(withProfile),
    };
  });

/**
 * The concrete source behind a spec: `auto` resolves to the key file when it
 * holds the key, otherwise the keyring. Every other source is itself.
 */
const holderOf = (spec: KeySpec, profile: string) =>
  Effect.gen(function* () {
    if (spec.source !== "auto") return spec;
    const file = yield* (yield* sourceFor({ source: "file" }, profile)).read;
    return file !== undefined || !(yield* keyringByDefault)
      ? ({ source: "file" } satisfies KeySpec)
      : ({ source: "keyring" } satisfies KeySpec);
  });

/** A key's place, as the user names it: a command is the command itself. */
const placeName = (spec: KeySpec) =>
  spec.source === "command" ? `\`${String(spec.command)}\`` : spec.source;

/** Where `auto` puts keys in this home: the keyring, or the key file. */
const autoPlace = Effect.map(keyringByDefault, (keyring) => (keyring ? "keyring" : "file"));

/** The places `alchemy profile key use` takes, `auto` left out. */
const places = Effect.gen(function* () {
  const sources = yield* keySources;
  return [...sources].filter(([name]) => name !== "auto");
});

const placesHint = Effect.gen(function* () {
  const named = (yield* places).filter(([name]) => name !== "command").map(([name]) => name);
  return (
    `Places: ${named.join(", ")}, or a command that prints the key ` +
    "(`alchemy profile key use 'op read op://Private/alchemy-{profile}/key'`)."
  );
});

/** Where each profile's key lives, by the place that holds it. */
const keyStatus = Effect.fn(function* ({ profile }: { profile: string | undefined }) {
  const config = yield* readConfig;
  const sealed = yield* openSealed;
  const profiles = profile === undefined ? yield* storedProfiles(sealed.vault) : [profile];
  const fallback = config.key.source === "auto" ? yield* autoPlace : placeName(config.key);
  yield* Console.log(`New profiles' keys go in: ${fallback}`);
  for (const name of profiles) {
    const spec = keySpecFor(config, name);
    // Read the source only: showing a key never creates one.
    const found = yield* Effect.result(
      Effect.gen(function* () {
        const bytes = yield* (yield* sourceFor(spec, name)).read;
        if (bytes === undefined) return undefined;
        return { kid: (yield* importKey(bytes)).kid, holder: yield* holderOf(spec, name) };
      }),
    );
    yield* Console.log(
      found._tag === "Failure"
        ? `- ${name}: ${placeName(spec)}, unavailable (${found.failure.message})`
        : found.success === undefined
          ? `- ${name}: no key yet`
          : `- ${name}: ${placeName(found.success.holder)}, key id ${found.success.kid}`,
    );
  }
  yield* Console.log(yield* placesHint);
});

const keyExportCommand = Command.make(
  "export",
  {
    profile: Flag.String("profile").pipe(
      Flag.withDescription("The profile whose key to print"),
      Flag.withDefault(DEFAULT_PROFILE_NAME),
    ),
  },
  Effect.fn(function* ({ profile }) {
    // Read the source only: exporting never creates a key, so a mistyped
    // name fails instead of printing a new key nothing is sealed with.
    const bytes = yield* (yield* sourceFor(keySpecFor(yield* readConfig, profile), profile)).read;
    if (bytes === undefined) {
      return yield* new UserInputError({ message: `Profile '${profile}' has no key.` });
    }
    const key = yield* importKey(bytes);
    yield* Effect.sync(() =>
      process.stderr.write(
        `alchemy: this is the key profile '${profile}' is sealed with. Keep it secret.\n`,
      ),
    );
    yield* Console.log(Buffer.from(key.bytes).toString("hex"));
  }, inCoordinator),
).pipe(Command.withDescription("Print a profile's key, to store it somewhere else yourself"));

/**
 * The place `use` was given: a value with whitespace is a command, a single
 * word is a source's name, and nothing asks, in a terminal.
 */
const targetOf = (place: string | undefined) =>
  Effect.gen(function* () {
    if (place !== undefined && /\s/.test(place.trim())) {
      return { source: "command", command: place.trim() } satisfies KeySpec;
    }
    if (place === "command") {
      return yield* new UserInputError({
        message:
          "Pass the command itself, e.g. `alchemy profile key use 'op read op://Private/alchemy-{profile}/key'`.",
      });
    }
    if (place !== undefined) return { source: place } satisfies KeySpec;
    if (!(yield* Interaction.Interaction).terminal.input) {
      return yield* new UserInputError({
        message: `Say where the keys go. ${yield* placesHint}`,
      });
    }
    const chosen = yield* Interaction.select({
      message: "Where should profile keys live?",
      options: (yield* places).map(([name, source]) => ({
        value: name,
        label: name,
        description: source.description,
      })),
    });
    if (chosen !== "command") return { source: chosen } satisfies KeySpec;
    const command = yield* Interaction.text({
      message: "The command that prints the key",
      description: "`{profile}` is replaced with the profile's name.",
      placeholder: "op read op://Private/alchemy-{profile}/key",
      validate: (value) => (value.trim() === "" ? "Enter a command." : undefined),
    });
    return { source: "command", command: command.trim() } satisfies KeySpec;
  });

const keyUseCommand = Command.make(
  "use",
  {
    place: Argument.String("place").pipe(
      Argument.withDescription(
        "keyring, file, a plugin's source, or a command that prints the key " +
          "(`{profile}` is the profile's name). Asks when left out, in a terminal.",
      ),
      Argument.optional,
      Argument.map(Option.getOrUndefined),
    ),
    profile: profileFlag,
  },
  Effect.fn(function* ({ place, profile }) {
    const target = yield* targetOf(place);
    const where = placeName(target);
    // A source that doesn't exist must never become where keys live.
    yield* openKeySource(target.source);
    const sealed = yield* openSealed;
    // Under the key lock: two moves, or a move and a first key being
    // created, can't interleave and lose every copy of a key. The profiles
    // are listed inside it, so one whose first key is being made is seen.
    const moved = yield* withLock(
      KEY_LOCK,
      Effect.gen(function* () {
        const profiles = profile === undefined ? yield* storedProfiles(sealed.vault) : [profile];
        const config = yield* readConfig;
        const moves: Array<{ name: string; from: KeySpec }> = [];
        // Copy every key first; the config changes only once all are in place.
        for (const name of profiles) {
          // Read through the configured source first: `auto` treats a keyring
          // it can't reach (headless Linux, Windows) as holding no key.
          const spec = keySpecFor(config, name);
          const key = yield* (yield* sourceFor(spec, name)).read;
          if (key === undefined && (yield* sealed.sealedDocumentExists(name))) {
            return yield* new UserInputError({
              message: `There is no key for profile '${name}' in ${placeName(spec)}, but its sealed documents exist. Nothing was changed.`,
            });
          }
          if (key !== undefined) {
            // `auto` is the key file or the keyring, and removing it removes
            // both; resolve it to the one holding the key, before the copy
            // below can write the other.
            const from = yield* holderOf(spec, name);
            const to = yield* sourceFor(target, name);
            const existing = yield* to.read;
            if (existing !== undefined && Buffer.compare(existing, key) !== 0) {
              return yield* new UserInputError({
                message:
                  `${where} already holds a different key for profile '${name}', which may be the only ` +
                  "copy of it. Nothing was changed; remove it yourself if you mean to replace it.",
              });
            }
            if (existing === undefined) {
              if (!to.writable) {
                return yield* new UserInputError({
                  message:
                    `${where} holds no key for profile '${name}'. Store it there first ` +
                    `(\`alchemy profile key export --profile ${name}\`), then run this again.`,
                });
              }
              yield* to.write(key);
              const stored = yield* to.read;
              if (stored === undefined || Buffer.compare(stored, key) !== 0) {
                return yield* new UserInputError({
                  message: `${where} did not keep the key for profile '${name}'; nothing was changed.`,
                });
              }
            }
            moves.push({ name, from });
          }
        }
        if (profile === undefined) {
          yield* writeConfig({ key: target, keys: {} });
        } else {
          yield* writeConfig({ keys: { ...config.keys, [profile]: target } });
        }
        // Remove old copies only into a built-in place alchemy writes itself,
        // and never when old and new are one place under two names (`auto`
        // and `keyring`). A command or a plugin's source may read the very
        // copy it would replace, so for those the old copy stays.
        const kept: string[] = [];
        const removesOld = ["auto", "file", "keyring"].includes(target.source);
        for (const { name, from } of moves) {
          const to = yield* holderOf(target, name);
          if (JSON.stringify(to) === JSON.stringify(from)) continue;
          if (!removesOld) {
            kept.push(`${name} (${placeName(from)})`);
            continue;
          }
          yield* (yield* sourceFor(from, name)).remove;
        }
        return { count: profiles.length, kept };
      }),
    );
    yield* Interaction.success(
      (profile === undefined
        ? `${moved.count} profile key${moved.count === 1 ? "" : "s"} now live in ${where}, and new profiles' keys will too.`
        : `The key for profile '${profile}' now lives in ${where}.`) +
        (moved.kept.length > 0
          ? ` The old copies are still there: ${moved.kept.join(", ")}. Remove them yourself once ${where} works.`
          : ""),
    );
  }, inCoordinator),
).pipe(Command.withDescription("Keep profile keys in another place"));

export const keyCommand = Command.make("key", { profile: profileFlag }, ({ profile }) =>
  inCoordinator(keyStatus({ profile })),
).pipe(
  Command.withDescription("Show where each profile's key lives"),
  Command.withSubcommands([keyUseCommand, keyExportCommand]),
);

export const profileCoordinatorCommands = [keyCommand] as const;

const coordinatorVersion = Effect.gen(function* () {
  const version = installedVersion(yield* rootDir);
  if (version !== undefined) return version;
  const own = (yield* Effect.promise(() => import("../../../package.json"))).default as {
    version: string;
  };
  return own.version;
});

const ownPeers = Effect.promise(() => import("../../../package.json")).pipe(
  Effect.map(
    (module) =>
      (module.default as { peerDependencies?: Record<string, string> }).peerDependencies ?? {},
  ),
);

const install = (options: { add?: ReadonlyArray<string>; remove?: ReadonlyArray<string> }) =>
  Effect.gen(function* () {
    const home = yield* rootDir;
    const version = yield* coordinatorVersion;
    const peers = yield* ownPeers;
    yield* Effect.try({
      try: () => installGlobal({ home, version, peers, reason: "upgrade", ...options }),
      catch: (cause) =>
        new UserInputError({ message: cause instanceof Error ? cause.message : String(cause) }),
    });
  });

const packages = Argument.String("package").pipe(
  Argument.withDescription("npm package, e.g. @alchemy.run/cloudflare"),
  Argument.atLeast(1),
);

const pluginAddCommand = Command.make(
  "add",
  { packages },
  // `installGlobal` refuses alchemy and its peers before touching anything.
  Effect.fn(function* ({ packages }) {
    const version = yield* coordinatorVersion;
    // alchemy's own packages release with it: pin them to the coordinator.
    const add = packages.map((name) =>
      name.startsWith("@alchemy.run/") && !name.slice(1).includes("@")
        ? `${name}@${version}`
        : name,
    );
    yield* install({ add });
    yield* Interaction.success(
      `Installed ${packages.join(", ")} into ${globalDir(yield* rootDir)}.`,
    );
  }, inCoordinator),
).pipe(Command.withDescription("Install plugins into the global install"));

const pluginRemoveCommand = Command.make(
  "remove",
  { packages },
  // `installGlobal` refuses alchemy and its peers before touching anything.
  Effect.fn(function* ({ packages }) {
    const installed = globalDependencies(yield* rootDir);
    const remove = packages.filter((name) => name in installed);
    if (remove.length === 0) {
      return yield* new UserInputError({ message: `None of ${packages.join(", ")} is installed.` });
    }
    yield* install({ remove });
    yield* Interaction.success(`Removed ${remove.join(", ")}.`);
  }, inCoordinator),
).pipe(Command.withDescription("Remove plugins from the global install"));

const listPlugins = Effect.fn(function* () {
  const home = yield* rootDir;
  const plugins = Object.entries(globalDependencies(home)).filter(
    ([name]) => !BASE_PACKAGES.includes(name),
  );
  yield* Console.log(
    `Global install: ${globalDir(home)} (alchemy ${installedVersion(home) ?? "none"})`,
  );
  if (plugins.length === 0) {
    yield* Console.log("No plugins. Add one with `alchemy plugin add <package>`.");
    return;
  }
  const providers = yield* Contributions.load(globalDirPath(home)).pipe(
    Effect.provide(PlatformServices),
    Effect.orElseSucceed(() => []),
  );
  for (const [name, version] of plugins) yield* Console.log(`- ${name}@${version}`);
  for (const provider of providers) {
    const parts = [
      provider.auth ? "auth" : undefined,
      provider.cli?.provider ? "commands" : undefined,
      ...Object.keys(provider.stateStores ?? {}).map((store) => `state store ${store}`),
      ...Object.keys(provider.keySources ?? {}).map((source) => `key source ${source}`),
      ...Object.keys(provider.profileBackends ?? {}).map((backend) => `profile backend ${backend}`),
    ].filter((part) => part !== undefined);
    if (parts.length > 0) yield* Console.log(`  ${provider.name}: ${parts.join(", ")}`);
  }
}, inCoordinator);

export const pluginCommand = Command.make("plugin", {}, () => listPlugins()).pipe(
  Command.withDescription("List the plugins in the global install (~/.alchemy/global)"),
  Command.withSubcommands([pluginAddCommand, pluginRemoveCommand]),
);

const npmView = (spec: string, field: string) => {
  const result = spawnSync("npm", ["view", spec, field, "--json"], {
    encoding: "utf8",
    shell: process.platform === "win32",
  });
  if (result.status !== 0) {
    throw new Error(`npm view ${spec} ${field} failed: ${result.stderr.trim()}`);
  }
  return JSON.parse(result.stdout) as unknown;
};

export const upgradeCommand = Command.make(
  "upgrade",
  {
    version: Flag.String("version").pipe(
      Flag.withDescription("The version to install (default: latest)"),
      Flag.optional,
      Flag.map(Option.getOrUndefined),
    ),
  },
  Effect.fn(function* ({ version }) {
    const home = yield* rootDir;
    if (profileRole(home) === "client") {
      return yield* new UserInputError({
        message:
          "This project has its own alchemy: upgrade it with your package manager " +
          "(e.g. `pnpm add alchemy@latest`). Run `alchemy upgrade` outside the project to upgrade the global install.",
      });
    }
    const target = yield* Effect.try({
      try: () => {
        const resolved = npmView(`alchemy@${version ?? "latest"}`, "version");
        const resolvedVersion = Array.isArray(resolved) ? resolved.at(-1) : resolved;
        const peers = npmView(`alchemy@${resolvedVersion}`, "peerDependencies") ?? {};
        return {
          version: String(resolvedVersion),
          peers: peers as Record<string, string>,
        };
      },
      catch: (cause) =>
        new UserInputError({ message: cause instanceof Error ? cause.message : String(cause) }),
    });
    const before = installedVersion(home);
    yield* Effect.try({
      try: () => installGlobal({ ...target, home, reason: "upgrade" }),
      catch: (cause) =>
        new UserInputError({ message: cause instanceof Error ? cause.message : String(cause) }),
    });
    const after = installedVersion(home);
    yield* Interaction.success(
      before === after
        ? `The global install is already at ${after}.`
        : `Upgraded the global install from ${before ?? "nothing"} to ${after}.`,
    );
  }),
).pipe(Command.withDescription("Upgrade the global install and its plugins"));
