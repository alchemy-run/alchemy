import { spawn, spawnSync } from "node:child_process";
import { Command, Flag } from "effect/cli";
import * as Argument from "effect/cli/Argument";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import path from "pathe";
import { serve } from "../../Auth/Coordinator.ts";
import {
  BUILTIN_KEY_SOURCES,
  type KeySpec,
  keySources,
  keySpecFor,
  keyFilePath,
  keyringByDefault,
  openKeySource,
  readConfig,
  writeConfig,
} from "../../Auth/KeySource.ts";
import { withLock } from "../../Auth/Lock.ts";
import { globalDirPath, PROFILE_NAME_PATTERN, rootDir } from "../../Auth/Paths.ts";
import { DEFAULT_PROFILE_NAME } from "../../Auth/Profile.ts";
import { encodeKey, importKey } from "../../Auth/Seal.ts";
import { KEY_LOCK, openCoordinatorVault, type Vault } from "../../Auth/Vault.ts";
import * as Contributions from "../../Contributions.ts";
import * as Interaction from "../../Interaction.ts";
import { writeFileAtomic } from "../../Util/AtomicFile.ts";
import {
  coordinatorCli,
  globalDependencies,
  globalDir,
  installedVersion,
  installGlobal,
  BASE_PACKAGES,
  packageName,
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
      Flag.withDescription("Serve the profile protocol on stdin/stdout"),
      Flag.withDefault(false),
    ),
  },
  Effect.fn(function* ({ stdio }) {
    if (!stdio) {
      return yield* new UserInputError({ message: "Only `--stdio` is supported." });
    }
    yield* serve;
  }),
).pipe(
  Command.withDescription("Serve profiles to project copies of alchemy (internal)"),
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

/** Whether `spec` holds `key` for `profile`; a source that fails holds nothing. */
const holds = (spec: KeySpec, profile: string, key: Uint8Array) =>
  Effect.gen(function* () {
    const read = yield* Effect.result((yield* sourceFor(spec, profile)).read);
    return read._tag === "Success" && read.success !== undefined && sameBytes(read.success, key);
  });

const sameBytes = (a: Uint8Array, b: Uint8Array) => Buffer.compare(a, b) === 0;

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

const keyShowCommand = Command.make(
  "show",
  { profile: profileFlag },
  Effect.fn(function* ({ profile }) {
    const config = yield* readConfig;
    const sources = yield* keySources;
    const describe = (source: string) =>
      sources.get(source)?.description ?? "not installed (no plugin provides it)";
    const sealed = yield* openSealed;
    const profiles = profile === undefined ? yield* storedProfiles(sealed.vault) : [profile];
    yield* Console.log(`default: ${config.key.source} (${describe(config.key.source)})`);
    for (const name of profiles) {
      const spec = keySpecFor(config, name);
      // Read the source only: showing a key never creates one.
      const kid = yield* Effect.result(
        sourceFor(spec, name).pipe(
          Effect.flatMap((source) => source.read),
          Effect.flatMap((bytes) =>
            bytes === undefined ? Effect.succeed(undefined) : importKey(bytes),
          ),
        ),
      );
      const where = spec.source === "command" ? `command \`${String(spec.command)}\`` : spec.source;
      yield* Console.log(
        `- ${name}: ${where}${config.keys[name] !== undefined ? "" : " (default)"}, ` +
          (kid._tag === "Failure"
            ? `unavailable (${kid.failure.message})`
            : kid.success === undefined
              ? "no key yet"
              : `key id ${kid.success.kid}`),
      );
    }
  }, inCoordinator),
).pipe(Command.withDescription("Show where each profile's key lives"));

const keySourcesCommand = Command.make(
  "sources",
  {},
  Effect.fn(function* () {
    const current = (yield* readConfig).key.source;
    for (const [name, source] of yield* keySources) {
      yield* Console.log(`${name === current ? "*" : "-"} ${name}: ${source.description}`);
    }
  }, inCoordinator),
).pipe(Command.withDescription("List the places profile keys can live"));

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

const keyMoveCommand = Command.make(
  "move",
  {
    source: Argument.String("source").pipe(
      Argument.withDescription(
        `Where the keys go: ${Object.keys(BUILTIN_KEY_SOURCES).join(", ")}, or a plugin's source`,
      ),
    ),
    profile: profileFlag,
    command: Flag.String("command").pipe(
      Flag.withDescription(
        "For the command source: the command that prints the key; `{profile}` is the profile's name",
      ),
      Flag.optional,
      Flag.map(Option.getOrUndefined),
    ),
  },
  Effect.fn(function* ({ source, profile, command }) {
    if (source === "command" && command === undefined) {
      return yield* new UserInputError({
        message:
          "The command source needs `--command`, e.g. `--command 'op read op://Private/alchemy-{profile}/key'`.",
      });
    }
    const target: KeySpec = source === "command" ? { source, command } : { source };
    // A source that doesn't exist must never become where keys live.
    yield* openKeySource(source);
    const sealed = yield* openSealed;
    // Under the key lock: two moves, or a move and a first key being
    // created, can't interleave and lose every copy of a key. The profiles
    // are listed inside it, so one whose first key is being made is seen.
    const moved = yield* withLock(
      KEY_LOCK,
      Effect.gen(function* () {
        const profiles = profile === undefined ? yield* storedProfiles(sealed.vault) : [profile];
        const config = yield* readConfig;
        const moves: Array<{ name: string; from: KeySpec; key: Uint8Array }> = [];
        // Copy every key first; the config changes only once all are in place.
        for (const name of profiles) {
          // Read through the configured source first: `auto` treats a keyring
          // it can't reach (headless Linux, Windows) as holding no key.
          const spec = keySpecFor(config, name);
          const key = yield* (yield* sourceFor(spec, name)).read;
          if (key === undefined && (yield* sealed.sealedDocumentExists(name))) {
            return yield* new UserInputError({
              message: `There is no key for profile '${name}' in '${spec.source}', but its sealed documents exist. Nothing was changed.`,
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
                  `'${source}' already holds a different key for profile '${name}', which may be the only ` +
                  "copy of it. Nothing was changed; remove it yourself if you mean to replace it.",
              });
            }
            if (existing === undefined) {
              if (!to.writable) {
                return yield* new UserInputError({
                  message:
                    `'${source}' holds no key for profile '${name}'. Store it there first ` +
                    `(\`alchemy profile key export --profile ${name}\`), then run this again.`,
                });
              }
              yield* to.write(key);
              const stored = yield* to.read;
              if (stored === undefined || Buffer.compare(stored, key) !== 0) {
                return yield* new UserInputError({
                  message: `'${source}' did not keep the key for profile '${name}'; nothing was changed.`,
                });
              }
            }
            moves.push({ name, from, key });
          }
        }
        if (profile === undefined) {
          yield* writeConfig({ key: target, keys: {} });
        } else {
          yield* writeConfig({ keys: { ...config.keys, [profile]: target } });
        }
        // Removing old copies, checking the new ones and putting old copies
        // back run uninterrupted: Ctrl-C in between could leave a key only in
        // memory.
        yield* Effect.uninterruptible(
          Effect.gen(function* () {
            const removed: Array<{ name: string; from: KeySpec; key: Uint8Array }> = [];
            for (const { name, from, key } of moves) {
              // The old and new places can be one under two names (`auto` and
              // `keyring`); removing the old copy there would remove the only one.
              const to = yield* holderOf(target, name);
              if (JSON.stringify(to) === JSON.stringify(from)) continue;
              // A removal that fails may still have happened (its helper was
              // interrupted after deleting): count it as removed either way.
              removed.push({ name, from, key });
              const removal = yield* Effect.result((yield* sourceFor(from, name)).remove);
              // A command can read the very copy just removed: check the key is
              // still where it went. A failing read counts as not holding it.
              if (yield* holds(target, name, key)) {
                if (removal._tag === "Failure") {
                  return yield* new UserInputError({
                    message:
                      `The keys now live in '${source}', but removing the old copy for profile '${name}' ` +
                      `from '${from.source}' failed (${removal.failure.message}). It, and the old copies ` +
                      "of any profiles after it, may still be there; remove them yourself if you want them gone.",
                  });
                }
                continue;
              }
              // Put back every copy removed so far, then the config they match.
              const keys = { ...config.keys };
              const notes: string[] = [];
              for (const old of removed) {
                const recovered = yield* Effect.result(
                  Effect.gen(function* () {
                    const back = yield* sourceFor(old.from, old.name);
                    if (back.writable) yield* Effect.ignore(back.write(old.key));
                    if (yield* holds(old.from, old.name, old.key)) return;
                    // The old place didn't take it back: keep it in a key file,
                    // beside (never over) a different key already there.
                    const file = { source: "file" } satisfies KeySpec;
                    const existing = yield* Effect.result((yield* sourceFor(file, old.name)).read);
                    // A file that can't be read is taken too: it may be a key.
                    const free =
                      existing._tag === "Success" &&
                      (existing.success === undefined || sameBytes(existing.success, old.key));
                    if (!free) {
                      // Named after the key, so it can't be a profile's key file
                      // or another key's recovery copy.
                      const fs = yield* FileSystem.FileSystem;
                      const kid = (yield* importKey(old.key)).kid;
                      const aside = `${keyFilePath(yield* rootDir, old.name)}.recovered-${kid}`;
                      // The same directory preparation the file source does.
                      yield* fs.makeDirectory(path.dirname(aside), { recursive: true });
                      yield* fs.chmod(path.dirname(aside), 0o700);
                      yield* writeFileAtomic(fs, aside, `${encodeKey(old.key)}\n`, 0o600);
                      notes.push(`the key for ${old.name} is in ${aside}`);
                      return;
                    }
                    yield* (yield* sourceFor(file, old.name)).write(old.key);
                    keys[old.name] = file;
                    notes.push(`the key for ${old.name} is now in its key file`);
                  }),
                );
                if (recovered._tag === "Failure") {
                  notes.push(
                    `the key for ${old.name} could not be put back: ${recovered.failure.message}`,
                  );
                }
              }
              yield* writeConfig(profile === undefined ? { key: config.key, keys } : { keys });
              return yield* new UserInputError({
                message:
                  `'${source}' stopped holding the key for profile '${name}' when its old copy was removed ` +
                  "(does it read that copy?). The old copies and the previous config were put back" +
                  (notes.length > 0 ? `, except that ${notes.join("; ")}.` : "."),
              });
            }
          }),
        );
        return profiles.length;
      }),
    );
    yield* Interaction.success(
      profile === undefined
        ? `${moved} profile key${moved === 1 ? "" : "s"} now live in '${source}', and new profiles' keys will too.`
        : `The key for profile '${profile}' now lives in '${source}'.`,
    );
  }, inCoordinator),
).pipe(Command.withDescription("Move profile keys to another place"));

export const keyCommand = Command.make("key").pipe(
  Command.withDescription("Manage the keys profiles are sealed with"),
  Command.withSubcommands([keyShowCommand, keySourcesCommand, keyMoveCommand, keyExportCommand]),
);

export const profileCoordinatorCommands = [serveCommand, keyCommand] as const;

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
  Effect.fn(function* ({ packages }) {
    const base = packages.filter((spec) => BASE_PACKAGES.includes(packageName(spec)));
    if (base.length > 0) {
      return yield* new UserInputError({
        message: `${base.join(", ")} is part of the global install, not a plugin. Use \`alchemy upgrade\` to change its version.`,
      });
    }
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
  Effect.fn(function* ({ packages }) {
    const base = packages.filter((spec) => BASE_PACKAGES.includes(packageName(spec)));
    if (base.length > 0) {
      return yield* new UserInputError({
        message: `${base.join(", ")} is part of the global install, not a plugin.`,
      });
    }
    const installed = globalDependencies(yield* rootDir);
    const remove = packages.filter((name) => name in installed && !BASE_PACKAGES.includes(name));
    if (remove.length === 0) {
      return yield* new UserInputError({ message: `None of ${packages.join(", ")} is installed.` });
    }
    yield* install({ remove });
    yield* Interaction.success(`Removed ${remove.join(", ")}.`);
  }, inCoordinator),
).pipe(Command.withDescription("Remove plugins from the global install"));

const pluginListCommand = Command.make(
  "list",
  {},
  Effect.fn(function* () {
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
        ...Object.keys(provider.profileBackends ?? {}).map(
          (backend) => `profile backend ${backend}`,
        ),
      ].filter((part) => part !== undefined);
      if (parts.length > 0) yield* Console.log(`  ${provider.name}: ${parts.join(", ")}`);
    }
  }, inCoordinator),
).pipe(Command.withDescription("List the plugins in the global install"));

export const pluginCommand = Command.make("plugin").pipe(
  Command.withDescription("Manage plugins in the global install (~/.alchemy/global)"),
  Command.withSubcommands([pluginAddCommand, pluginRemoveCommand, pluginListCommand]),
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
