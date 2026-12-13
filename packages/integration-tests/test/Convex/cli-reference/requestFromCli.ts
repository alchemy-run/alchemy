import { expect } from "@alchemy.run/test";
import { getEnv } from "alchemy/Auth/Env";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Stream from "effect/Stream";
import { CONVEX_CLI } from "../support.ts";

/** Not a key: the CLI calls no server when it only writes the request. */
export const ADMIN_KEY = "push-request-test|not-a-key";

/**
 * The request that the app's own CLI builds: `--write-push-request` makes
 * `convex deploy` write the request to a file and stop, and with
 * `--push-all-modules` it asks no server for the modules it already has.
 */
export const requestFromCli = Effect.fn(function* (appDir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: "alchemy-convex-push-request-" });
  const file = path.join(dir, "request");
  // No `CONVEX_*` variable of this machine may select another deployment.
  const parent: Record<string, string> = {};
  for (const key of [
    "PATH",
    "SystemRoot",
    "PATHEXT",
    "TMP",
    "TEMP",
    "TMPDIR",
    "COMSPEC",
    "LOCALAPPDATA",
  ]) {
    const value = yield* getEnv(key);
    if (value !== undefined) parent[key] = value;
  }
  const child = yield* spawner.spawn(
    ChildProcess.make(
      CONVEX_CLI,
      [
        "deploy",
        "--typecheck",
        "disable",
        "--codegen",
        "disable",
        "--write-push-request",
        file,
        "--push-all-modules",
      ],
      {
        cwd: appDir,
        env: {
          ...parent,
          HOME: dir,
          USERPROFILE: dir,
          // No Sentry client, and a deployment address where nothing listens.
          CI: "1",
          CONVEX_SELF_HOSTED_URL: "http://127.0.0.1:9",
          CONVEX_SELF_HOSTED_ADMIN_KEY: ADMIN_KEY,
        },
        extendEnv: false,
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      },
    ),
  );
  const [exitCode, stdout, stderr] = yield* Effect.all(
    [
      child.exitCode,
      child.stdout.pipe(Stream.decodeText(), Stream.mkString),
      child.stderr.pipe(Stream.decodeText(), Stream.mkString),
    ],
    { concurrency: "unbounded" },
  );
  expect(`${Number(exitCode)}\n${stdout}\n${stderr}`).toMatch(/^0\n/);
  return yield* fs.readFileString(`${file}.json`);
});
