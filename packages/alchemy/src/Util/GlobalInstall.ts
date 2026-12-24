/**
 * The global install, `~/.alchemy/global`: an npm project holding one copy
 * of alchemy with its peers and the plugins installed for use outside any
 * project. That copy is the coordinator: it runs the CLI outside projects,
 * and it is the only copy that reads or writes profiles. Project copies ask
 * it over stdio (see `Auth/Coordinator.ts`).
 *
 * This module imports nothing but `node:*`, because the launcher
 * (`bin/cli.js`) loads it from `lib/` before any dependency can load.
 */
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * `ALCHEMY_HOME`, or `~/.alchemy`, for the launcher only: it runs before any
 * dependency loads, so it has no `Config` to read it through. Everything
 * else takes the home its caller read through `Config` (`Auth/Paths.ts`'s
 * `rootDir`). An empty `ALCHEMY_HOME` counts as unset.
 */
export const homeDir = (): string =>
  // oxlint-disable-next-line node/no-process-env -- the launcher runs before effect can load
  path.resolve(process.env.ALCHEMY_HOME || path.join(os.homedir(), ".alchemy"));

/** The npm project of the global install in `home`. */
export const globalDir = (home: string): string => path.join(home, "global");

/** The coordinator: alchemy inside the global install. */
export const coordinatorDir = (home: string): string =>
  path.join(globalDir(home), "node_modules", "alchemy");

/** The coordinator's launcher, run as `node <it> profile serve --stdio`. */
export const coordinatorCli = (home: string): string =>
  path.join(coordinatorDir(home), "bin", "cli.js");

/** This copy of alchemy's package directory. */
export const ownPackageDir = (): string =>
  path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))));

const realpath = (file: string): string => {
  try {
    return fs.realpathSync(file);
  } catch {
    return file;
  }
};

const isInside = (child: string, parent: string): boolean => {
  const relative = path.relative(realpath(parent), realpath(child));
  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
};

/** A checkout of alchemy's own repository, rather than an installed copy. */
export const isCheckout = (packageDir: string = ownPackageDir()): boolean =>
  !packageDir.split(path.sep).includes("node_modules") &&
  !packageDir.split("/").includes("node_modules");

/** Whether `packageDir` is the coordinator of `home` itself. */
export const isCoordinator = (home: string, packageDir: string = ownPackageDir()): boolean =>
  isInside(packageDir, globalDir(home));

/**
 * Who owns profiles in this process: the coordinator (and a checkout of
 * alchemy, which tests and develops against its own home), or a client that
 * asks the coordinator.
 */
export const profileRole = (
  home: string,
  packageDir: string = ownPackageDir(),
): "coordinator" | "client" =>
  isCheckout(packageDir) || isCoordinator(home, packageDir) ? "coordinator" : "client";

/** `node_modules/alchemy` from `dir` up, as Node would resolve `alchemy` there. */
export const findLocalInstall = (dir: string): string | undefined => {
  for (let current = dir; ;) {
    const candidate = path.join(current, "node_modules", "alchemy");
    if (fs.existsSync(path.join(candidate, "package.json"))) return candidate;
    const parent = path.dirname(current);
    if (parent === current) return undefined;
    current = parent;
  }
};

/**
 * The install a launcher in `packageDir` should run for a command started in
 * `cwd`: the project's own copy, or outside any project the coordinator,
 * set up on first use. `undefined` when that is `packageDir` itself.
 */
export const resolveHandoff = (
  packageDir: string,
  cwd: string,
  home: string,
): string | undefined => {
  const self = realpath(packageDir);
  const local = findLocalInstall(cwd);
  if (local !== undefined) return realpath(local) === self ? undefined : local;
  // Set up the coordinator, or move it forward to this launcher's version:
  // `npx alchemy@<newer>` outside a project should run that version.
  const own = readPackage(packageDir);
  const installed = installedVersion(home);
  const peers = own.peerDependencies ?? {};
  if (installed === undefined) {
    installGlobal({ home, version: own.version, peers, reason: "setup" });
  } else if (compareVersions(own.version, installed) > 0) {
    try {
      installGlobal({ home, version: own.version, peers, reason: "upgrade" });
    } catch (error) {
      // Offline, or the registry failed: the installed coordinator still works.
      process.stderr.write(
        `alchemy: could not update the global install to ${own.version}, running ${installed}: ` +
          `${error instanceof Error ? error.message : String(error)}\n`,
      );
    }
  }
  return realpath(coordinatorDir(home)) === self ? undefined : coordinatorDir(home);
};

interface PackageJson {
  readonly name?: string;
  readonly version: string;
  readonly dependencies?: Record<string, string>;
  readonly peerDependencies?: Record<string, string>;
  readonly [key: string]: unknown;
}

const readPackage = (dir: string): PackageJson =>
  JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));

/** The installs an upgrade moved aside, newest first. */
const movedAside = (home: string): string[] => {
  const dir = globalDir(home);
  const parent = path.dirname(dir);
  let entries: string[];
  try {
    entries = fs.readdirSync(parent);
  } catch {
    return [];
  }
  return entries
    .filter((name) => name.startsWith(`${path.basename(dir)}.old-`))
    .map((name) => path.join(parent, name))
    .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
};

/**
 * Put back the install an interrupted upgrade moved aside: `swap` renames
 * `global` to `global.old-<pid>` before moving the new one in, so a crash
 * between the two leaves no `global`. Call with the install lock held, so a
 * swap in progress is never mistaken for a crashed one.
 */
const recoverInterruptedSwap = (home: string) => {
  if (fs.existsSync(globalDir(home))) return;
  const newest = movedAside(home)[0];
  if (newest === undefined) return;
  try {
    fs.renameSync(newest, globalDir(home));
  } catch {}
};

/** The coordinator's version, or `undefined` when there is none. */
export const installedVersion = (home: string): string | undefined => {
  if (!fs.existsSync(globalDir(home)) && movedAside(home).length > 0) {
    withInstallLock(path.dirname(globalDir(home)), () => recoverInterruptedSwap(home));
  }
  return readInstalledVersion(home);
};

const readInstalledVersion = (home: string): string | undefined => {
  try {
    return readPackage(coordinatorDir(home)).version;
  } catch {
    return undefined;
  }
};

/** The packages pinned in the global install's `package.json`. */
export const globalDependencies = (home: string): Record<string, string> => {
  try {
    return readPackage(globalDir(home)).dependencies ?? {};
  } catch {
    return {};
  }
};

/** `-1`, `0` or `1`, comparing `a` with `b` as semver, prereleases included. */
export const compareVersions = (a: string, b: string): number => {
  const [aCore = "", aPre] = a.split("-", 2) as [string, string | undefined];
  const [bCore = "", bPre] = b.split("-", 2) as [string, string | undefined];
  const parts = (core: string) => core.split(".").map((part) => Number(part) || 0);
  const [x, y] = [parts(aCore), parts(bCore)];
  for (let i = 0; i < 3; i++) {
    if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) < (y[i] ?? 0) ? -1 : 1;
  }
  if (aPre === bPre) return 0;
  if (aPre === undefined) return 1;
  if (bPre === undefined) return -1;
  const [p, q] = [aPre.split("."), bPre.split(".")];
  for (let i = 0; i < Math.max(p.length, q.length); i++) {
    const [l, r] = [p[i], q[i]];
    if (l === r) continue;
    if (l === undefined) return -1;
    if (r === undefined) return 1;
    const [ln, rn] = [Number(l), Number(r)];
    if (!Number.isNaN(ln) && !Number.isNaN(rn)) return ln < rn ? -1 : 1;
    return l < r ? -1 : 1;
  }
  return 0;
};

/** The scope of alchemy's own packages, released in lockstep with alchemy. */
const FIRST_PARTY_SCOPE = "@alchemy.run/";

const PEERS = ["effect", "@effect/platform-node", "@effect/platform-bun"];

/** The packages the global install pins itself; never added or removed as plugins. */
export const BASE_PACKAGES: ReadonlyArray<string> = ["alchemy", ...PEERS];

/** The package name in an npm spec: `@scope/name@1.2.3` → `@scope/name`. */
export const packageName = (spec: string): string => {
  const at = spec.indexOf("@", spec.startsWith("@") ? 1 : 0);
  return at === -1 ? spec : spec.slice(0, at);
};

// oxlint-disable-next-line effecttsgo/extends-native-error -- the launcher loads this module before effect can load
export class GlobalInstallError extends Error {
  override readonly name = "GlobalInstallError";
}

/**
 * Install alchemy `version` into the global install, with its peers and
 * every plugin already installed there; first-party plugins move to the same
 * version. The new install is built in `global.next` and replaces `global`
 * only once npm succeeds, so a failed install leaves the working one alone.
 * Never moves the coordinator back to an older version. A lock keeps two
 * processes from installing at once.
 */
export const installGlobal = (options: {
  readonly home: string;
  readonly version: string;
  readonly peers: Readonly<Record<string, string>>;
  readonly reason: "setup" | "upgrade";
  readonly add?: ReadonlyArray<string>;
  readonly remove?: ReadonlyArray<string>;
}): void => {
  const base = [...(options.add ?? []), ...(options.remove ?? [])].filter((spec) =>
    BASE_PACKAGES.includes(packageName(spec)),
  );
  if (base.length > 0) {
    // Their versions move only with alchemy's, forward: `alchemy upgrade`.
    throw new GlobalInstallError(`${base.join(", ")} can't be added or removed as a plugin`);
  }
  const { home } = options;
  const dir = globalDir(home);
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  withInstallLock(path.dirname(dir), () => {
    recoverInterruptedSwap(home);
    const current = readInstalledVersion(home);
    if (options.reason === "setup" && current !== undefined && !options.add && !options.remove) {
      return;
    }
    const target =
      current !== undefined && compareVersions(current, options.version) > 0
        ? current
        : options.version;
    const dependencies: Record<string, string> = { ...globalDependencies(home) };
    for (const name of options.remove ?? []) delete dependencies[name];
    dependencies.alchemy = target;
    for (const name of PEERS) {
      // A newer coordinator keeps its own peers.
      if (target === options.version) dependencies[name] = options.peers[name] ?? "latest";
      else dependencies[name] ??= options.peers[name] ?? "latest";
    }
    for (const name of Object.keys(dependencies)) {
      if (name.startsWith(FIRST_PARTY_SCOPE)) dependencies[name] = target;
    }
    const next = `${dir}.next`;
    fs.rmSync(next, { recursive: true, force: true });
    fs.mkdirSync(next, { recursive: true });
    fs.writeFileSync(
      path.join(next, "package.json"),
      `${JSON.stringify({ name: "alchemy-global", private: true, type: "module", dependencies }, null, 2)}\n`,
    );
    const verb = current === undefined ? "setting up" : "updating";
    process.stderr.write(`alchemy: ${verb} the global install in ${dir}\n`);
    const lock = path.join(path.dirname(dir), "global.lock");
    const npm = (args: ReadonlyArray<string>) => {
      // Touch the lock first, so a slow install isn't taken for a crashed one.
      touch(lock);
      return spawnSync("npm", [...args, "--prefix", next, "--no-fund", "--no-audit"], {
        stdio: ["ignore", 2, 2],
        // Passed explicitly: Bun otherwise uses the environment it started with.
        // oxlint-disable-next-line node/no-process-env -- npm gets the whole environment
        env: process.env,
        shell: process.platform === "win32",
      });
    };
    let result = npm(["install"]);
    if (result.status === 0 && options.add && options.add.length > 0) {
      result = npm(["install", "--save-exact", ...options.add]);
    }
    if (result.status !== 0) {
      fs.rmSync(next, { recursive: true, force: true });
      throw new GlobalInstallError(
        `could not install into ${next}` + (result.error ? `: ${result.error.message}` : ""),
      );
    }
    swap(dir, next);
  });
};

/** Put `next` in place of `dir`, keeping `dir` until `next` is there. */
const swap = (dir: string, next: string) => {
  if (!fs.existsSync(dir)) {
    fs.renameSync(next, dir);
    return;
  }
  const old = `${dir}.old-${process.pid}`;
  fs.renameSync(dir, old);
  try {
    fs.renameSync(next, dir);
  } catch (error) {
    fs.renameSync(old, dir);
    throw error;
  }
  // A coordinator still running from `old` keeps the modules it has loaded;
  // one it imports later comes from the new install. Rare (a lazy import in
  // a long `alchemy dev`), and the protocol between them is unchanged.
  fs.rmSync(old, { recursive: true, force: true });
};

const touch = (file: string) => {
  try {
    const now = new Date();
    fs.utimesSync(file, now, now);
  } catch {}
};

/** Whether the process that wrote `<lock>/pid` is gone. */
const holderIsGone = (lock: string) => {
  try {
    const pid = Number(fs.readFileSync(path.join(lock, "pid"), "utf8"));
    if (!Number.isInteger(pid) || pid <= 0) return false;
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
};

/**
 * Run `fn` holding `<dir>/global.lock`, a directory created atomically with
 * the holder's pid in it. A lock whose holder has exited (an install stopped
 * with Ctrl-C), or older than ten minutes, is taken over.
 */
const withInstallLock = (dir: string, fn: () => void) => {
  const lock = path.join(dir, "global.lock");
  const wait = new Int32Array(new SharedArrayBuffer(4));
  let told = false;
  for (;;) {
    try {
      fs.mkdirSync(lock);
      fs.writeFileSync(path.join(lock, "pid"), String(process.pid));
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      try {
        if (holderIsGone(lock) || Date.now() - fs.statSync(lock).mtimeMs > 10 * 60_000) {
          fs.rmSync(lock, { recursive: true, force: true });
          continue;
        }
      } catch {}
      if (!told) {
        process.stderr.write(`alchemy: waiting for another install in ${dir} to finish\n`);
        told = true;
      }
      Atomics.wait(wait, 0, 0, 200);
    }
  }
  try {
    fn();
  } finally {
    // Only a lock that is still ours: another waiter may have taken it over.
    let owner: string | undefined;
    try {
      owner = fs.readFileSync(path.join(lock, "pid"), "utf8");
    } catch {}
    if (owner === String(process.pid)) fs.rmSync(lock, { recursive: true, force: true });
  }
};
