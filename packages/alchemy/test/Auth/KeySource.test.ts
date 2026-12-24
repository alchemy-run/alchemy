import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import * as os from "node:os";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "@alchemy.run/test";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import path from "pathe";
import { keyFilePath } from "@/Auth/KeySource.ts";
import { ProfileStore } from "@/Auth/Profile.ts";
import { importKey } from "@/Auth/Seal.ts";
import { resetVaults } from "@/Auth/Vault.ts";
import { fakeProgram } from "../Util/fixtures/global/sandbox.ts";
import { type TempHomeServices, withTempHome } from "./tempHome.ts";

const fakeKeyring = fileURLToPath(new URL("./fixtures/fake-keyring.js", import.meta.url));
const cli = fileURLToPath(new URL("../../bin/cli.js", import.meta.url));

/**
 * The default home, `~/.alchemy`, under a temp HOME with a fake keyring
 * first on PATH, where `alchemy <args>` runs in its own process: the runtime
 * reads HOME only when it starts.
 */
const inDefaultHome = (
  fn: (sandbox: {
    readonly home: string;
    readonly keyring: () => Record<string, string>;
    readonly alchemy: (
      mode: "working" | "broken" | "forgetful" | "failing-clear" | "one-way",
      ...args: string[]
    ) => { status: number | null; output: string };
  }) => void,
) => {
  const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), "alchemy-keyring-")));
  try {
    const bin = path.join(dir, "bin");
    mkdirSync(bin);
    for (const tool of ["secret-tool", "security"]) {
      fakeProgram(bin, tool, fakeKeyring, { FAKE_KEYRING_TOOL: tool });
    }
    const keyringFile = path.join(dir, "keyring.json");
    const envFor = (mode: string) => {
      const env: Record<string, string | undefined> = {
        ...process.env,
        HOME: dir,
        PATH: `${bin}:${process.env.PATH}`,
        FAKE_KEYRING: keyringFile,
        FAKE_KEYRING_MODE: mode,
      };
      delete env.ALCHEMY_HOME;
      delete env.CI;
      return env;
    };
    // Never run against the real home.
    const probe = spawnSync(process.execPath, ["-e", "console.log(require('os').homedir())"], {
      env: envFor("working"),
      encoding: "utf8",
    });
    if (probe.stdout.trim() !== dir) throw new Error(`HOME did not move to ${dir}`);
    fn({
      home: path.join(dir, ".alchemy"),
      keyring: () => (existsSync(keyringFile) ? JSON.parse(readFileSync(keyringFile, "utf8")) : {}),
      alchemy: (mode, ...args) => {
        const result = spawnSync(process.execPath, [cli, ...args], {
          cwd: dir,
          env: envFor(mode),
          encoding: "utf8",
          timeout: 60_000,
        });
        return { status: result.status, output: result.stdout + result.stderr };
      },
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

/** A plaintext profile, as alchemy wrote them before sealing. */
const plaintextProfile = (home: string, name: string) => {
  mkdirSync(path.join(home, "profiles", name), { recursive: true });
  writeFileSync(
    path.join(home, "profiles", name, "neon.json"),
    JSON.stringify({
      format: "alchemy.profile/v1",
      provider: "Neon",
      metadata: {},
      values: { method: "token" },
    }),
  );
};

const options = { tags: ["unit", "local"], exclusive: true } as const;
const slow = { ...options, timeout: 120_000 } as const;
const keyringPlatform = process.platform !== "linux" && process.platform !== "darwin";

describe("the auto key source", () => {
  it.live.skipIf(keyringPlatform)(
    "seals a profile with a key in the keyring when there is one",
    () =>
      Effect.sync(() =>
        inDefaultHome(({ home, keyring, alchemy }) => {
          plaintextProfile(home, "work");
          const listed = alchemy("working", "profile", "list");
          expect(listed.output).toContain("work: Neon (token)");
          expect(Object.keys(keyring())).toEqual([`profile:work:${home}`]);
          expect(existsSync(path.join(home, "keys", "work.key"))).toBe(false);
          expect(existsSync(path.join(home, "profiles/work/neon.sealed"))).toBe(true);
          // Read back from the keyring by the next run.
          expect(alchemy("working", "profile", "list").output).toContain("work: Neon (token)");
        }),
      ),
    slow,
  );

  it.live.skipIf(keyringPlatform)(
    "falls back to a key file when the keyring can't be reached",
    () =>
      Effect.sync(() =>
        inDefaultHome(({ home, keyring, alchemy }) => {
          plaintextProfile(home, "work");
          expect(alchemy("broken", "profile", "list").output).toContain("work: Neon (token)");
          expect(existsSync(path.join(home, "keys", "work.key"))).toBe(true);
          expect(keyring()).toEqual({});
        }),
      ),
    slow,
  );

  it.live.skipIf(keyringPlatform)(
    "falls back to a key file when the keyring doesn't keep the key",
    () =>
      Effect.sync(() =>
        inDefaultHome(({ home, keyring, alchemy }) => {
          plaintextProfile(home, "work");
          expect(alchemy("forgetful", "profile", "list").output).toContain("work: Neon (token)");
          expect(existsSync(path.join(home, "keys", "work.key"))).toBe(true);
          expect(keyring()).toEqual({});
          expect(alchemy("forgetful", "profile", "list").output).toContain("work: Neon (token)");
        }),
      ),
    slow,
  );

  it.live.skipIf(keyringPlatform)(
    "a keyring that stops answering never gets a profile a new key",
    () =>
      Effect.sync(() =>
        inDefaultHome(({ home, alchemy }) => {
          plaintextProfile(home, "work");
          plaintextProfile(home, "other");
          alchemy("working", "profile", "list");
          const sealed = path.join(home, "profiles/work/neon.sealed");
          const before = readFileSync(sealed, "utf8");

          const listed = alchemy("broken", "profile", "list");
          // Listed, without what it can't read.
          expect(listed.output).toMatch(/- work\n/);
          expect(listed.output).not.toContain("work: Neon");
          expect(readFileSync(sealed, "utf8")).toBe(before);
          expect(existsSync(path.join(home, "keys", "work.key"))).toBe(false);
        }),
      ),
    slow,
  );

  it.live.skipIf(keyringPlatform)(
    "moves a key from the keyring to a file without losing it",
    () =>
      Effect.sync(() =>
        inDefaultHome(({ home, keyring, alchemy }) => {
          plaintextProfile(home, "work");
          alchemy("working", "profile", "list");
          expect(Object.keys(keyring())).toEqual([`profile:work:${home}`]);

          const moved = alchemy("working", "profile", "key", "move", "file");
          expect(moved.status).toBe(0);
          expect(existsSync(path.join(home, "keys", "work.key"))).toBe(true);
          expect(keyring()).toEqual({});
          expect(alchemy("working", "profile", "list").output).toContain("work: Neon (token)");
        }),
      ),
    slow,
  );

  it.live.skipIf(process.platform !== "linux")(
    "puts the key back when removing it from the keyring fails after deleting it",
    () =>
      Effect.sync(() =>
        inDefaultHome(({ home, keyring, alchemy }) => {
          plaintextProfile(home, "work");
          alchemy("working", "profile", "list");
          const account = `profile:work:${home}`;
          const key = keyring()[account];
          expect(key).toBeDefined();

          // The new place reads the very entry the move removes.
          const command = `secret-tool lookup service alchemy account 'profile:{profile}:${home}'`;
          const moved = alchemy(
            "failing-clear",
            "profile",
            "key",
            "move",
            "command",
            "--command",
            command,
          );
          expect(moved.status).not.toBe(0);
          expect(moved.output).toContain("The old copies and the previous config were put back");
          expect(keyring()[account]).toBe(key);
          expect(alchemy("working", "profile", "list").output).toContain("work: Neon (token)");
        }),
      ),
    slow,
  );

  it.live.skipIf(process.platform !== "linux")(
    "keeps a key the keyring won't take back beside, never over, a different key file",
    () =>
      Effect.sync(() =>
        inDefaultHome(({ home, keyring, alchemy }) => {
          plaintextProfile(home, "work");
          alchemy("working", "profile", "list");
          expect(
            alchemy("working", "profile", "key", "move", "keyring", "--profile", "work").status,
          ).toBe(0);
          const account = `profile:work:${home}`;
          const key = keyring()[account]!;
          // An old, different key left in the key file.
          const stale = "ab".repeat(32);
          mkdirSync(path.join(home, "keys"), { recursive: true });
          writeFileSync(path.join(home, "keys", "work.key"), `${stale}\n`);

          const command = `secret-tool lookup service alchemy account 'profile:{profile}:${home}'`;
          const moved = alchemy(
            "one-way",
            "profile",
            "key",
            "move",
            "command",
            "--profile",
            "work",
            "--command",
            command,
          );
          expect(moved.status).not.toBe(0);
          expect(readFileSync(path.join(home, "keys", "work.key"), "utf8").trim()).toBe(stale);
          const recovered = readdirSync(path.join(home, "keys")).filter((file) =>
            file.startsWith("work.key.recovered-"),
          );
          expect(recovered).toHaveLength(1);
          expect(readFileSync(path.join(home, "keys", recovered[0]!), "utf8").trim()).toBe(
            key.trim(),
          );
          expect(moved.output).toContain(recovered[0]!);
        }),
      ),
    slow,
  );

  it.live.skipIf(keyringPlatform)(
    "moves every key when the keyring can't be reached",
    () =>
      Effect.sync(() =>
        inDefaultHome(({ home, alchemy }) => {
          plaintextProfile(home, "work");
          alchemy("broken", "profile", "list");
          const key = readFileSync(path.join(home, "keys", "work.key"), "utf8");

          // The empty `default` profile has no key anywhere; that is not an error.
          const moved = alchemy("broken", "profile", "key", "move", "file");
          expect(moved.output).toMatch(/profile keys? now live in 'file'/);
          expect(moved.status).toBe(0);
          expect(readFileSync(path.join(home, "keys", "work.key"), "utf8")).toBe(key);
        }),
      ),
    slow,
  );

  it.live(
    "a custom ALCHEMY_HOME keeps its keys in files, never the keyring",
    () =>
      withTempHome((home) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const profiles = yield* ProfileStore;
          yield* profiles.createProfile("work");
          yield* profiles.setProviderConfig("work", "Neon", { method: "token" });
          expect(yield* fs.exists(keyFilePath(home, "work"))).toBe(true);
        }),
      ),
    options,
  );
});

/** `alchemy profile key <args>` in `home`, run by this checkout's CLI. */
const keyCommand = (home: string, ...args: string[]) => {
  const env: Record<string, string | undefined> = { ...process.env, ALCHEMY_HOME: home };
  // CI keeps profiles in memory; these commands are about the ones on disk.
  delete env.CI;
  const result = spawnSync(process.execPath, [cli, "profile", "key", ...args], {
    cwd: home,
    env,
    encoding: "utf8",
    timeout: 60_000,
  });
  return { status: result.status, stdout: result.stdout, output: result.stdout + result.stderr };
};

describe("alchemy profile key", () => {
  const withProfiles = <A, E>(
    effect: (home: string, external: string) => Effect.Effect<A, E, TempHomeServices>,
  ) =>
    withTempHome((home) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const profiles = yield* ProfileStore;
        for (const name of ["work", "home"]) {
          yield* profiles.createProfile(name);
          yield* profiles.setProviderConfig(name, "Neon", { method: "token" });
        }
        const external = yield* fs.makeTempDirectoryScoped({ prefix: "alchemy-external-" });
        return yield* effect(home, external);
      }).pipe(Effect.scoped),
    );

  const config = (home: string) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      return JSON.parse(yield* fs.readFileString(path.join(home, "config.json"))).profiles;
    });

  it.live(
    "shows, exports and moves one profile's key, then every key",
    () =>
      withProfiles((home, external) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const profiles = yield* ProfileStore;
          const workKey = (yield* fs.readFileString(keyFilePath(home, "work"))).trim();
          const kid = (yield* importKey(Buffer.from(workKey, "hex"))).kid;

          const shown = keyCommand(home, "show");
          expect(shown.status).toBe(0);
          expect(shown.stdout).toContain("default: auto");
          expect(shown.stdout).toContain(`- work: auto (default), key id ${kid}`);
          expect(shown.stdout).toContain("- home: auto (default), key id");

          const exported = keyCommand(home, "export", "--profile", "work");
          expect(exported.status).toBe(0);
          expect(exported.stdout.trim()).toBe(workKey);
          yield* fs.writeFileString(path.join(external, "work"), exported.stdout);

          const command = `cat ${external}/{profile}`;
          const moved = keyCommand(
            home,
            "move",
            "command",
            "--profile",
            "work",
            "--command",
            command,
          );
          expect(moved.output).toContain("The key for profile 'work' now lives in 'command'.");
          expect(yield* config(home)).toMatchObject({
            keys: { work: { source: "command", command } },
          });
          expect(yield* fs.exists(keyFilePath(home, "work"))).toBe(false);
          expect(keyCommand(home, "show", "--profile", "work").stdout).toContain(
            `- work: command \`${command}\`, key id ${kid}`,
          );
          resetVaults();
          expect((yield* profiles.getProfile("work"))?.providers.Neon).toEqual({
            method: "token",
          });

          const all = keyCommand(home, "move", "file");
          expect(all.output).toMatch(/\d+ profile keys now live in 'file'/);
          expect(yield* config(home)).toEqual(
            expect.objectContaining({ key: { source: "file" }, keys: {} }),
          );
          expect((yield* fs.readFileString(keyFilePath(home, "work"))).trim()).toBe(workKey);
          resetVaults();
          expect((yield* profiles.getProfile("work"))?.providers.Neon).toEqual({
            method: "token",
          });
        }),
      ),
    { ...options, timeout: 120_000 },
  );

  it.live(
    "never creates a key to export, refuses bad names, and keeps a key moved onto its own place",
    () =>
      withProfiles((home) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const workKey = yield* fs.readFileString(keyFilePath(home, "work"));

          const typo = keyCommand(home, "export", "--profile", "wrok");
          expect(typo.status).not.toBe(0);
          expect(typo.output).toContain("Profile 'wrok' has no key.");
          expect(yield* fs.exists(keyFilePath(home, "wrok"))).toBe(false);

          const traversal = keyCommand(home, "export", "--profile", "../../x");
          expect(traversal.status).not.toBe(0);
          expect(traversal.output).toContain("is not a valid profile name");

          // `auto` already keeps this key in the file: moving it there must
          // not remove the old copy, which is the same file.
          const moved = keyCommand(home, "move", "file", "--profile", "work");
          expect(moved.status).toBe(0);
          expect(yield* fs.readFileString(keyFilePath(home, "work"))).toBe(workKey);
        }),
      ),
    { ...options, timeout: 120_000 },
  );

  it.live(
    "puts the key and the config back when the new place reads the copy being removed",
    () =>
      withProfiles((home) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const workKey = yield* fs.readFileString(keyFilePath(home, "work"));
          const before = yield* config(home).pipe(Effect.orElseSucceed(() => undefined));

          const command = `cat ${home}/keys/{profile}.key`;
          const moved = keyCommand(
            home,
            "move",
            "command",
            "--profile",
            "work",
            "--command",
            command,
          );
          expect(moved.status).not.toBe(0);
          expect(moved.output).toContain("The old copies and the previous config were put back.");
          expect(yield* fs.readFileString(keyFilePath(home, "work"))).toBe(workKey);
          const after = yield* config(home);
          expect(after.keys?.work).toEqual(before?.keys?.work);
        }),
      ),
    { ...options, timeout: 120_000 },
  );

  it.live(
    "a move of every key that fails partway puts every removed key back",
    () =>
      withProfiles((home, external) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const profiles = yield* ProfileStore;
          const homeKey = yield* fs.readFileString(keyFilePath(home, "home"));
          const workKey = yield* fs.readFileString(keyFilePath(home, "work"));
          // Only `home` has a copy of its own; `work` falls back to the file
          // the move removes, so `home` moves first and `work` then fails.
          yield* fs.writeFileString(path.join(external, "home"), homeKey);
          const command = `cat ${external}/{profile} 2>/dev/null || cat ${home}/keys/{profile}.key`;

          const moved = keyCommand(home, "move", "command", "--command", command);
          expect(moved.status).not.toBe(0);
          expect(moved.output).toContain("The old copies and the previous config were put back.");
          expect(yield* fs.readFileString(keyFilePath(home, "home"))).toBe(homeKey);
          expect(yield* fs.readFileString(keyFilePath(home, "work"))).toBe(workKey);
          expect((yield* config(home)).key).toEqual({ source: "auto" });
          resetVaults();
          for (const name of ["home", "work"]) {
            expect((yield* profiles.getProfile(name))?.providers.Neon).toEqual({ method: "token" });
          }
        }),
      ),
    { ...options, timeout: 120_000 },
  );

  it.live(
    "never makes a source that isn't installed the place keys live",
    () =>
      withProfiles((home) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const before = (yield* fs.exists(path.join(home, "config.json")))
            ? yield* fs.readFileString(path.join(home, "config.json"))
            : undefined;
          const moved = keyCommand(home, "move", "typo");
          expect(moved.status).not.toBe(0);
          expect(moved.output).toContain("The key source 'typo' is not installed.");
          const after = (yield* fs.exists(path.join(home, "config.json")))
            ? yield* fs.readFileString(path.join(home, "config.json"))
            : undefined;
          expect(after).toBe(before);
        }),
      ),
    { ...options, timeout: 120_000 },
  );

  it.live(
    "a directory that isn't a profile's name doesn't stop a move of every key",
    () =>
      withProfiles((home) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          yield* fs.makeDirectory(path.join(home, "profiles", "old copy"), { recursive: true });
          const moved = keyCommand(home, "move", "file");
          expect(moved.status).toBe(0);
          expect(moved.output).toMatch(/profile keys now live in 'file'/);
        }),
      ),
    { ...options, timeout: 120_000 },
  );

  it.live(
    "refuses a move that could lose a key, and changes nothing",
    () =>
      withProfiles((home, external) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const homeKey = yield* fs.readFileString(keyFilePath(home, "home"));

          const noCommand = keyCommand(home, "move", "command", "--profile", "home");
          expect(noCommand.status).not.toBe(0);
          expect(noCommand.output).toContain("The command source needs `--command`");

          // Another key already lives where this one would go.
          yield* fs.writeFileString(path.join(external, "home"), "ef".repeat(32));
          const command = `cat ${external}/{profile}`;
          const clash = keyCommand(
            home,
            "move",
            "command",
            "--profile",
            "home",
            "--command",
            command,
          );
          expect(clash.status).not.toBe(0);
          expect(clash.output).toContain("already holds a different key for profile 'home'");

          // A command that can't print the key yet.
          const missing = keyCommand(
            home,
            "move",
            "command",
            "--profile",
            "work",
            "--command",
            command,
          );
          expect(missing.status).not.toBe(0);
          expect(missing.output).toContain(`cat ${external}/work\` exited with 1`);

          expect(yield* fs.readFileString(keyFilePath(home, "home"))).toBe(homeKey);
          expect(yield* fs.exists(keyFilePath(home, "work"))).toBe(true);
          expect(yield* fs.exists(path.join(home, "config.json"))).toBe(false);
        }),
      ),
    { ...options, timeout: 120_000 },
  );
});
