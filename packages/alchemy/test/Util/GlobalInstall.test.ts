import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "@alchemy.run/test";
import * as Effect from "effect/Effect";
import {
  compareVersions,
  coordinatorDir,
  globalDir,
  GlobalInstallError,
  installedVersion,
  installGlobal,
  packageName,
  profileRole,
  resolveHandoff,
} from "@/Util/GlobalInstall.ts";
import { fakeInstall, inSandbox } from "./fixtures/global/sandbox.ts";

const sandboxed = { tags: ["unit", "local"], exclusive: true } as const;
const live = <A>(fn: () => Promise<A>) => Effect.promise(fn);

const globalManifest = (home: string) =>
  JSON.parse(readFileSync(join(globalDir(home), "package.json"), "utf8")).dependencies as Record<
    string,
    string
  >;

it.effect(
  "reads the package name from an npm spec",
  () =>
    Effect.sync(() => {
      expect(packageName("alchemy@1.0.0")).toBe("alchemy");
      expect(packageName("@alchemy.run/aws@2.0.0")).toBe("@alchemy.run/aws");
      expect(packageName("@alchemy.run/aws")).toBe("@alchemy.run/aws");
      expect(packageName("effect")).toBe("effect");
    }),
  { tags: ["unit"] },
);

it.effect(
  "refuses alchemy and its peers as plugins, before touching the install",
  () =>
    Effect.sync(() => {
      const home = "/nonexistent/alchemy-home";
      for (const spec of ["alchemy@1.0.0", "effect@3.0.0", "@effect/platform-node"]) {
        expect(() =>
          installGlobal({ home, version: "2.0.0", peers: {}, reason: "upgrade", add: [spec] }),
        ).toThrow(GlobalInstallError);
      }
      expect(() =>
        installGlobal({
          home,
          version: "2.0.0",
          peers: {},
          reason: "upgrade",
          remove: ["alchemy"],
        }),
      ).toThrow(GlobalInstallError);
    }),
  { tags: ["unit"] },
);

it.effect(
  "compares versions as semver, prereleases included",
  () =>
    Effect.sync(() => {
      expect(compareVersions("2.0.0", "2.0.0")).toBe(0);
      expect(compareVersions("2.0.1", "2.0.0")).toBe(1);
      expect(compareVersions("2.0.0", "10.0.0")).toBe(-1);
      expect(compareVersions("2.0.0-beta.10", "2.0.0-beta.9")).toBe(1);
      expect(compareVersions("2.0.0", "2.0.0-beta.99")).toBe(1);
      expect(compareVersions("2.0.0-beta", "2.0.0-beta.1")).toBe(-1);
      expect(compareVersions("2.0.0-alpha.1", "2.0.0-beta.1")).toBe(-1);
    }),
  { tags: ["unit"] },
);

describe("profile role", { tags: ["unit", "local"] }, () => {
  it.live(
    "a checkout and the coordinator own profiles, a project's copy asks",
    () =>
      live(() =>
        inSandbox(({ home, dir }) => {
          expect(profileRole(home, join(dir, "src", "alchemy", "packages", "alchemy"))).toBe(
            "coordinator",
          );
          expect(profileRole(home, join(dir, "app", "node_modules", "alchemy"))).toBe("client");
          fakeInstall(coordinatorDir(home), { version: "2.0.0" });
          expect(profileRole(home, coordinatorDir(home))).toBe("coordinator");
        }),
      ),
    sandboxed,
  );
});

describe("installGlobal", { tags: ["unit", "local"] }, () => {
  it.live(
    "sets up the global install once, with alchemy's peers",
    () =>
      live(() =>
        inSandbox(({ home, npmCalls }) => {
          expect(installedVersion(home)).toBeUndefined();
          installGlobal({ home, version: "2.0.0", peers: { effect: "^4.0.0" }, reason: "setup" });
          expect(installedVersion(home)).toBe("2.0.0");
          expect(globalManifest(home)).toMatchObject({ alchemy: "2.0.0", effect: "^4.0.0" });
          expect(existsSync(`${globalDir(home)}.next`)).toBe(false);

          installGlobal({ home, version: "2.0.0", peers: {}, reason: "setup" });
          expect(npmCalls()).toHaveLength(1);
        }),
      ),
    sandboxed,
  );

  it.live(
    "an upgrade keeps plugins and moves first-party ones to alchemy's version",
    () =>
      live(() =>
        inSandbox(({ home }) => {
          installGlobal({
            home,
            version: "2.0.0",
            peers: {},
            reason: "upgrade",
            add: ["@alchemy.run/aws@2.0.0", "some-plugin@1.4.0"],
          });
          expect(globalManifest(home)).toMatchObject({
            "@alchemy.run/aws": "2.0.0",
            "some-plugin": "1.4.0",
          });

          installGlobal({ home, version: "2.1.0", peers: {}, reason: "upgrade" });
          expect(installedVersion(home)).toBe("2.1.0");
          expect(globalManifest(home)).toMatchObject({
            alchemy: "2.1.0",
            "@alchemy.run/aws": "2.1.0",
            "some-plugin": "1.4.0",
          });

          installGlobal({
            home,
            version: "2.1.0",
            peers: {},
            reason: "upgrade",
            remove: ["some-plugin"],
          });
          expect(globalManifest(home)["some-plugin"]).toBeUndefined();
        }),
      ),
    sandboxed,
  );

  it.live(
    "never moves the coordinator back to an older version",
    () =>
      live(() =>
        inSandbox(({ home }) => {
          installGlobal({ home, version: "3.0.0", peers: { effect: "4.1.0" }, reason: "setup" });
          installGlobal({ home, version: "2.0.0", peers: { effect: "4.0.0" }, reason: "upgrade" });
          expect(installedVersion(home)).toBe("3.0.0");
          // A newer coordinator keeps its own peers.
          expect(globalManifest(home).effect).toBe("4.1.0");
        }),
      ),
    sandboxed,
  );

  it.live(
    "takes over the lock of an install that was stopped (Ctrl-C) instead of waiting",
    () =>
      live(() =>
        inSandbox(({ home }) => {
          const lock = join(home, "global.lock");
          mkdirSync(lock, { recursive: true });
          // The pid of a process that has exited.
          const gone = spawnSync(process.execPath, ["-e", ""]).pid;
          writeFileSync(join(lock, "pid"), String(gone));
          installGlobal({ home, version: "2.0.0", peers: {}, reason: "setup" });
          expect(installedVersion(home)).toBe("2.0.0");
          expect(existsSync(lock)).toBe(false);
        }),
      ),
    sandboxed,
  );

  it.live(
    "a failed install leaves the working one in place",
    () =>
      live(() =>
        inSandbox(({ home }) => {
          installGlobal({ home, version: "2.0.0", peers: {}, reason: "setup" });
          process.env.FAKE_NPM_FAIL = "1";
          expect(() =>
            installGlobal({ home, version: "2.1.0", peers: {}, reason: "upgrade" }),
          ).toThrow(GlobalInstallError);
          expect(installedVersion(home)).toBe("2.0.0");
          expect(existsSync(`${globalDir(home)}.next`)).toBe(false);
          expect(existsSync(join(globalDir(home), "..", "global.lock"))).toBe(false);
        }),
      ),
    sandboxed,
  );

  it.live(
    "puts back an install an interrupted upgrade moved aside",
    () =>
      live(() =>
        inSandbox(({ home }) => {
          installGlobal({ home, version: "2.0.0", peers: {}, reason: "setup" });
          // A crash between moving `global` aside and moving the new one in.
          renameSync(globalDir(home), `${globalDir(home)}.old-12345`);
          expect(installedVersion(home)).toBe("2.0.0");
          expect(existsSync(globalDir(home))).toBe(true);
          expect(existsSync(`${globalDir(home)}.old-12345`)).toBe(false);
        }),
      ),
    sandboxed,
  );
});

describe("resolveHandoff", { tags: ["unit", "local"] }, () => {
  it.live(
    "in a project, runs the project's copy, or this one when it is that copy",
    () =>
      live(() =>
        inSandbox(({ home, dir, npmCalls }) => {
          const shim = join(dir, "prefix", "lib", "node_modules", "alchemy");
          fakeInstall(shim, { version: "2.0.0" });
          const project = join(dir, "app");
          const local = join(project, "node_modules", "alchemy");
          fakeInstall(local, { version: "1.9.0" });
          mkdirSync(join(project, "src", "deep"), { recursive: true });

          expect(resolveHandoff(shim, join(project, "src", "deep"), home)).toBe(local);
          expect(resolveHandoff(local, project, home)).toBeUndefined();
          // Linked into the project (pnpm), it is still the same copy.
          const linked = join(dir, "linked");
          mkdirSync(join(linked, "node_modules"), { recursive: true });
          symlinkSync(local, join(linked, "node_modules", "alchemy"));
          expect(resolveHandoff(local, linked, home)).toBeUndefined();
          // A project never touches the global install.
          expect(npmCalls()).toEqual([]);
          expect(existsSync(globalDir(home))).toBe(false);
        }),
      ),
    sandboxed,
  );

  it.live(
    "outside a project, sets up the coordinator on first use and runs it",
    () =>
      live(() =>
        inSandbox(({ home, dir }) => {
          const shim = join(dir, "prefix", "lib", "node_modules", "alchemy");
          fakeInstall(shim, { version: "2.0.0", peerDependencies: { effect: "^4.0.0" } });
          const elsewhere = join(dir, "elsewhere");
          mkdirSync(elsewhere);

          expect(resolveHandoff(shim, elsewhere, home)).toBe(coordinatorDir(home));
          expect(installedVersion(home)).toBe("2.0.0");
          expect(globalManifest(home).effect).toBe("^4.0.0");
          // The coordinator runs itself.
          expect(resolveHandoff(coordinatorDir(home), elsewhere, home)).toBeUndefined();
        }),
      ),
    sandboxed,
  );

  it.live(
    "a newer launcher moves the coordinator forward, and runs the old one when offline",
    () =>
      live(() =>
        inSandbox(({ home, dir }) => {
          installGlobal({ home, version: "2.0.0", peers: {}, reason: "setup" });
          const elsewhere = join(dir, "elsewhere");
          mkdirSync(elsewhere);
          const newer = join(dir, "npx", "node_modules", "alchemy");
          fakeInstall(newer, { version: "2.2.0" });

          process.env.FAKE_NPM_FAIL = "1";
          expect(resolveHandoff(newer, elsewhere, home)).toBe(coordinatorDir(home));
          expect(installedVersion(home)).toBe("2.0.0");

          delete process.env.FAKE_NPM_FAIL;
          expect(resolveHandoff(newer, elsewhere, home)).toBe(coordinatorDir(home));
          expect(installedVersion(home)).toBe("2.2.0");

          // An older launcher leaves it alone.
          const older = join(dir, "old", "node_modules", "alchemy");
          fakeInstall(older, { version: "1.0.0" });
          expect(resolveHandoff(older, elsewhere, home)).toBe(coordinatorDir(home));
          expect(installedVersion(home)).toBe("2.2.0");
        }),
      ),
    sandboxed,
  );
});
