import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodePath from "node:path";
import { Credentials, fromDeployment, team } from "@alchemy.run/convex/Credentials";
import * as management from "@distilled.cloud/convex/management";
import { Stage } from "alchemy/Stage";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

const PREFIX = "alchemy-convex-test-";

/**
 * Convex derives a project's slug from its name and refuses one over 64
 * characters. A name a deleted project once had (every rerun's) gets a
 * 6-character suffix, and tests add up to three more (`-a`, `-2`) for a
 * second project.
 */
const MAX_NAME = 55;

/**
 * A deterministic project name for this test and stage. A long stage (a linked
 * worktree's) is cut and suffixed with a hash, so the name stays under Convex's
 * limit and still differs per stage.
 */
export const testName = Effect.fn(function* (suffix: string) {
  const stage = yield* Stage;
  const name = `${PREFIX}${suffix}-${stage}`.toLowerCase().replace(/[^a-z0-9-]/g, "-");
  if (name.length <= MAX_NAME) return name;
  const hash = yield* Effect.sync(() =>
    NodeCrypto.createHash("sha256").update(name).digest("hex").slice(0, 8),
  );
  return `${name.slice(0, MAX_NAME - hash.length - 1)}-${hash}`;
});

/** The projects with exactly this name. */
export const projectsNamed = Effect.fn(function* (name: string) {
  const teamId = yield* team;
  const items = yield* Stream.runCollect(management.listProjects.items({ teamId, q: name }));
  return Array.from(items).filter((project) => project.name === name);
});

/** Run a Deployment API call against one deployment with the test token. */
export const onDeployment = <A, E, R>(url: string, effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const { token } = yield* yield* Credentials;
    return yield* effect.pipe(Effect.provide(fromDeployment({ url, token })));
  });

/** The fixture Convex app. */
export const FIXTURE_DIR = NodePath.join(import.meta.dirname, "fixtures/backend");

/** The fixture Convex app written with Effect declarations and Layers. */
export const EFFECT_FIXTURE_DIR = NodePath.join(import.meta.dirname, "fixtures/effect");

/** The fixture Convex app whose action binds an SQS queue. */
export const EFFECT_BINDINGS_FIXTURE_DIR = NodePath.join(
  import.meta.dirname,
  "fixtures/effect-bindings",
);

/** The fixture Convex app for self-hosted backends. */
export const SELF_HOSTED_FIXTURE_DIR = NodePath.join(import.meta.dirname, "fixtures/selfhosted");

/** The Convex CLI that this package installs, for tests that compare with it. */
export const CONVEX_CLI = NodePath.join(import.meta.dirname, "../../node_modules/.bin/convex");

/** Run the Convex CLI in an app folder. The key goes through the environment, never argv. */
export const convexCli = (
  args: ReadonlyArray<string>,
  env: Record<string, string>,
  cwd: string = FIXTURE_DIR,
) =>
  Effect.sync(() => {
    const result = NodeChildProcess.spawnSync(CONVEX_CLI, [...args], {
      cwd,
      env: {
        NODE_ENV: "production",
        PATH: process.env.PATH ?? "",
        HOME: process.env.HOME ?? "",
        ...env,
      },
      encoding: "utf8",
    });
    return { code: result.status, output: `${result.stdout}${result.stderr}` };
  });

/**
 * A private copy of the fixture app, so a test can change files and push them.
 * It lives under this package so the app finds the `convex` package.
 */
export const scratchApp = Effect.fn(function* (name: string, source: string = FIXTURE_DIR) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dir = path.join(import.meta.dirname, "../../.alchemy/convex-apps", name);
  yield* fs.remove(dir, { recursive: true, force: true });
  yield* fs.makeDirectory(path.dirname(dir), { recursive: true });
  yield* fs.copy(source, dir);
  yield* fs.remove(path.join(dir, "convex/_generated"), { recursive: true, force: true });
  return dir;
});

/** A Convex app with components, a schema, HTTP routes, crons, an auth config and convex.json options. */
export const PUSH_REQUEST_FIXTURE_DIR = NodePath.join(import.meta.dirname, "fixtures/push-request");

const nodeModule = (name: string) => `"use node";
import { createHash } from "node:crypto";
import { actionGeneric } from "convex/server";
import isNumber from "${name}";

export const digest = actionGeneric({
  args: {},
  handler: async () => createHash("sha256").update(String(isNumber(1))).digest("hex"),
});
`;

/**
 * Adds what the fixture cannot hold in this repository: an installed package
 * and a module that imports it. The package is a real one, because a backend
 * installs an external package from the npm registry. Only its name and
 * version are read on this machine.
 */
export const addExternalPackage = Effect.fn(function* (
  appDir: string,
  spec = "7.0.0",
  name = "is-number",
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const packageDir = path.join(appDir, "node_modules", name);
  yield* fs.makeDirectory(packageDir, { recursive: true });
  yield* fs.writeFileString(
    path.join(packageDir, "package.json"),
    JSON.stringify({ name: "is-number", version: "7.0.0", main: "index.js" }),
  );
  yield* fs.writeFileString(
    path.join(packageDir, "index.js"),
    `module.exports = (value) => typeof value === "number";\n`,
  );
  yield* fs.writeFileString(
    path.join(appDir, "package.json"),
    JSON.stringify({
      name: "convex-push-request-test-fixture",
      private: true,
      type: "module",
      dependencies: { convex: "1.51.2", [name]: spec },
    }),
  );
  yield* fs.writeFileString(path.join(appDir, "convex/nodeTools.ts"), nodeModule(name));
});
