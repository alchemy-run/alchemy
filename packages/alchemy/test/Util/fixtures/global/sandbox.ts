import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const fakeNpm = fileURLToPath(new URL("./fake-npm.js", import.meta.url));
export const fakeCoordinator = fileURLToPath(new URL("./fake-coordinator.js", import.meta.url));

/**
 * A temp directory with `ALCHEMY_HOME` at `<dir>/home` and a fake `npm`
 * first on PATH, so nothing reaches the registry or the real home. The
 * environment is restored, and the directory removed, when `fn` settles.
 */
export const inSandbox = async <A>(
  fn: (sandbox: {
    readonly dir: string;
    readonly home: string;
    readonly bin: string;
    /** Every npm call so far, as its arguments. */
    readonly npmCalls: () => ReadonlyArray<ReadonlyArray<string>>;
  }) => A | Promise<A>,
): Promise<A> => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "alchemy-global-")));
  const home = join(dir, "home");
  const bin = join(dir, "bin");
  const log = join(dir, "npm.log");
  mkdirSync(bin);
  fakeProgram(bin, "npm", fakeNpm);
  const saved = { ...process.env };
  process.env.ALCHEMY_HOME = home;
  process.env.PATH = `${bin}:${process.env.PATH}`;
  process.env.FAKE_NPM_LOG = log;
  delete process.env.FAKE_NPM_FAIL;
  try {
    return await fn({
      dir,
      home,
      bin,
      npmCalls: () => {
        try {
          return readFileSync(log, "utf8")
            .trim()
            .split("\n")
            .filter(Boolean)
            .map((line: string) => JSON.parse(line));
        } catch {
          return [];
        }
      },
    });
  } finally {
    for (const key of Object.keys(process.env)) {
      if (!(key in saved)) delete process.env[key];
    }
    Object.assign(process.env, saved);
    rmSync(dir, { recursive: true, force: true });
  }
};

/** Put `name` in `bin`, running `script` with this runtime and `env` set. */
export const fakeProgram = (
  bin: string,
  name: string,
  script: string,
  env: Record<string, string> = {},
) => {
  const file = join(bin, name);
  const exports = Object.entries(env)
    .map(([key, value]) => `export ${key}=${JSON.stringify(value)}\n`)
    .join("");
  writeFileSync(
    file,
    `#!/bin/sh\n${exports}exec ${JSON.stringify(process.execPath)} ${JSON.stringify(script)} "$@"\n`,
  );
  chmodSync(file, 0o755);
};

/** An installed copy of alchemy at `dir`: its package.json and launcher. */
export const fakeInstall = (
  dir: string,
  pkg: { version: string; [key: string]: unknown },
  launcher = `console.log(JSON.stringify({ ran: ${JSON.stringify(dir)}, args: process.argv.slice(2) }));\n`,
) => {
  mkdirSync(join(dir, "bin"), { recursive: true });
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ name: "alchemy", type: "module", ...pkg }),
  );
  writeFileSync(join(dir, "bin", "cli.js"), launcher);
};
