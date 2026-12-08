import * as NodePath from "node:path";
import { buildPushRequest } from "@alchemy.run/convex/internal/bundle/pushRequest";
import {
  resolveConvexPackage,
  SUPPORTED_CONVEX_VERSIONS,
} from "@alchemy.run/convex/internal/bundle/toolchain";
import { expect, layer } from "@alchemy.run/test";
import { PlatformServices } from "alchemy/Util/PlatformServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Stream from "effect/Stream";
import { CONVEX_CLI, FIXTURE_DIR, scratchApp } from "./support.ts";

const unit = { tags: ["unit", "provider:convex", "local"] };
const local = { tags: ["provider:convex", "local"], timeout: 120_000 };

/** A Convex app with components, a schema, HTTP routes, crons, an auth config and convex.json options. */
const PUSH_REQUEST_FIXTURE_DIR = NodePath.join(import.meta.dirname, "fixtures/push-request");

/** Not a key: the CLI calls no server when it only writes the request. */
const ADMIN_KEY = "push-request-test|not-a-key";

const NODE_MODULE = `"use node";
import { createHash } from "node:crypto";
import { actionGeneric } from "convex/server";
import leftOut from "left-out";

export const digest = actionGeneric({
  args: {},
  handler: async () => createHash("sha256").update(leftOut).digest("hex"),
});
`;

/** Adds what the fixture cannot hold in this repository: an installed package and a module that imports it. */
const addExternalPackage = Effect.fn(function* (appDir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const packageDir = path.join(appDir, "node_modules/left-out");
  yield* fs.makeDirectory(packageDir, { recursive: true });
  yield* fs.writeFileString(
    path.join(packageDir, "package.json"),
    JSON.stringify({ name: "left-out", version: "1.2.3", main: "index.js" }),
  );
  yield* fs.writeFileString(path.join(packageDir, "index.js"), `module.exports = "left out";\n`);
  yield* fs.writeFileString(
    path.join(appDir, "package.json"),
    JSON.stringify({
      name: "convex-push-request-test-fixture",
      private: true,
      type: "module",
      dependencies: { convex: "1.49.0", "left-out": "1.2.3" },
    }),
  );
  yield* fs.writeFileString(path.join(appDir, "convex/nodeTools.ts"), NODE_MODULE);
});

/**
 * The request that the app's own CLI builds: `--write-push-request` makes
 * `convex deploy` write the request to a file and stop, and with
 * `--push-all-modules` it asks no server for the modules it already has.
 */
const requestFromCli = Effect.fn(function* (appDir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: "alchemy-convex-push-request-" });
  const file = path.join(dir, "request");
  // No `CONVEX_*` variable of this machine may select another deployment.
  const parent = yield* Effect.sync(() =>
    Object.fromEntries(
      Object.entries(process.env).filter(
        (entry): entry is [string, string] =>
          entry[1] !== undefined && !entry[0].toUpperCase().startsWith("CONVEX_"),
      ),
    ),
  );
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

/** `undefined` for equal texts, or where they first differ. A whole request is too long to print. */
const firstDifference = (ours: string, theirs: string): string | undefined => {
  if (ours === theirs) return undefined;
  let offset = 0;
  while (ours.charAt(offset) === theirs.charAt(offset)) offset += 1;
  const around = (text: string) =>
    JSON.stringify(text.slice(Math.max(0, offset - 60), offset + 60));
  return `lengths ${ours.length} and ${theirs.length}, first difference at ${offset}: builder ${around(ours)}, CLI ${around(theirs)}`;
};

const build = Effect.fn(function* (appDir: string) {
  const { request, inputs } = yield* buildPushRequest({ appDir });
  return { request, inputs, text: JSON.stringify({ adminKey: ADMIN_KEY, ...request }) };
});

layer(PlatformServices)("convex push request", (it) => {
  it.effect(
    "is byte-equal to the request of the app's own CLI",
    () =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const appDir = yield* scratchApp("push-request", PUSH_REQUEST_FIXTURE_DIR);
        yield* addExternalPackage(appDir);
        const fromCli = yield* requestFromCli(appDir);
        const { request, inputs, text } = yield* build(appDir);
        expect(firstDifference(text, fromCli)).toBeUndefined();

        // The fixture still has every kind of content, so the comparison above covers each rule.
        expect(SUPPORTED_CONVEX_VERSIONS).toContain(request.appDefinition.udfServerVersion);
        expect(request.nodeVersion).toBe("22");
        expect(request.nodeDependencies).toEqual([{ name: "left-out", version: "1.2.3" }]);
        expect(request.appDefinition.schema?.path).toBe("schema.js");
        expect(request.appDefinition.dependencies).toEqual(["counter"]);
        const modules = request.appDefinition.changedModules.map(
          (module) => `${module.environment} ${module.path}`,
        );
        const chunks = modules.filter((module) => module.startsWith("isolate _deps/"));
        expect(chunks.length).toBeGreaterThan(0);
        expect(
          modules
            .filter((module) => !chunks.includes(module))
            .toSorted((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
        ).toEqual([
          "isolate auth.config.js",
          "isolate crons.js",
          "isolate http.js",
          "isolate notes.js",
          "isolate shared/text.js",
          "node nodeTools.js",
        ]);
        // The order of the components is esbuild's, so they are compared by path.
        expect(
          Object.fromEntries(
            request.componentDefinitions.map((component) => [
              component.definitionPath,
              {
                dependencies: component.dependencies,
                schema: component.schema?.path,
                functions: component.functions.map((module) => module.path),
              },
            ]),
          ),
        ).toEqual({
          counter: {
            dependencies: ["../components/ledger"],
            schema: "schema.js",
            functions: ["counts.js"],
          },
          "../components/ledger": {
            dependencies: [],
            schema: undefined,
            functions: ["entries.js"],
          },
        });
        // `bundler.includeSourcesContent` reaches the functions, but not the schema or the auth config.
        const withSources = (sourceMap: string | undefined) =>
          sourceMap?.includes('"sourcesContent"') ?? false;
        const sourceMapOf = (modulePath: string) =>
          request.appDefinition.changedModules.find((module) => module.path === modulePath)
            ?.sourceMap;
        expect(withSources(sourceMapOf("notes.js"))).toBe(true);
        expect(withSources(sourceMapOf("auth.config.js"))).toBe(false);
        expect(withSources(request.appDefinition.schema?.sourceMap)).toBe(false);

        const real = yield* (yield* FileSystem.FileSystem).realPath(appDir);
        expect(inputs).toContain(path.join(real, "convex.json"));
        expect(inputs).toContain(path.join(real, "convex/notes.ts"));
        expect(inputs).toContain(path.join(real, "components/ledger/entries.ts"));
        expect(inputs).not.toContain(path.join(real, "convex/notes.draft.ts"));
      }),
    local,
  );

  it.effect(
    "is byte-equal for an app without convex.json and convex.config, and for two builds at one time",
    () =>
      Effect.gen(function* () {
        const plain = yield* scratchApp("push-request-plain");
        const components = yield* scratchApp("push-request-pair", PUSH_REQUEST_FIXTURE_DIR);
        const [plainFromCli, componentsFromCli] = [
          yield* requestFromCli(plain),
          yield* requestFromCli(components),
        ];
        // No build changes the working directory, so two can run in one process.
        const [plainBuilt, componentsBuilt] = yield* Effect.all([build(plain), build(components)], {
          concurrency: 2,
        });
        expect(firstDifference(plainBuilt.text, plainFromCli)).toBeUndefined();
        expect(firstDifference(componentsBuilt.text, componentsFromCli)).toBeUndefined();
        expect(plainBuilt.request.functions).toBe("convex/");
        expect(plainBuilt.request.componentDefinitions).toEqual([]);
        expect(plainBuilt.request.appDefinition.definition.path).toBe("convex.config.js");
        expect("nodeVersion" in plainBuilt.request).toBe(false);
        expect((yield* buildPushRequest({ appDir: plain, dryRun: true })).request.dryRun).toBe(
          true,
        );
      }),
    local,
  );

  it.effect(
    "fails with GeneratedCodeMissing when a module imports a _generated file that is absent",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const appDir = yield* scratchApp("push-request-generated");
        yield* fs.writeFileString(
          path.join(appDir, "convex/typed.ts"),
          `import { query } from "./_generated/server";\nexport const get = query({ args: {}, handler: async () => 1 });\n`,
        );
        const error = yield* buildPushRequest({ appDir }).pipe(Effect.flip);
        expect(error._tag).toBe("GeneratedCodeMissing");
        expect(error.message).toContain("convex codegen");
      }),
    local,
  );

  it.effect(
    "fails with BundleFailed for code that esbuild rejects",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const appDir = yield* scratchApp("push-request-broken");
        yield* fs.writeFileString(
          path.join(appDir, "convex/broken.ts"),
          `import "./does-not-exist";\nexport const a = 1;\n`,
        );
        const error = yield* buildPushRequest({ appDir }).pipe(Effect.flip);
        expect(error._tag).toBe("BundleFailed");
        expect(error.message).toContain("does-not-exist");
      }),
    local,
  );

  it.effect(
    "fails with InvalidConvexProject for two auth configs, and for a missing functions folder",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const appDir = yield* scratchApp("push-request-invalid");
        yield* fs.writeFileString(path.join(appDir, "convex/auth.config.ts"), `export default {};`);
        yield* fs.writeFileString(path.join(appDir, "convex/auth.config.js"), `export default {};`);
        expect((yield* buildPushRequest({ appDir }).pipe(Effect.flip))._tag).toBe(
          "InvalidConvexProject",
        );
        yield* fs.writeFileString(path.join(appDir, "convex.json"), `{"functions":"absent/"}`);
        expect((yield* buildPushRequest({ appDir }).pipe(Effect.flip))._tag).toBe(
          "InvalidConvexProject",
        );
      }),
    local,
  );

  it.effect(
    "refuses a convex version outside the supported list before it reads the app",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const appDir = yield* fs.makeTempDirectoryScoped();
        const convexDir = path.join(appDir, "node_modules/convex");
        yield* fs.makeDirectory(convexDir, { recursive: true });
        yield* fs.writeFileString(path.join(convexDir, "package.json"), `{"version":"1.0.0"}`);
        // The folder has no package.json and no functions folder: only the version check ran.
        const error = yield* buildPushRequest({ appDir }).pipe(Effect.flip);
        expect(error).toMatchObject({
          _tag: "UnsupportedConvexVersion",
          version: "1.0.0",
          supported: SUPPORTED_CONVEX_VERSIONS,
        });
      }),
    unit,
  );

  it.effect(
    "fails with ConvexPackageNotFound when convex is not installed",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const appDir = yield* fs.makeTempDirectoryScoped();
        expect((yield* resolveConvexPackage(appDir).pipe(Effect.flip))._tag).toBe(
          "ConvexPackageNotFound",
        );
      }),
    unit,
  );

  it.effect(
    "supports the convex version that this repository installs",
    () =>
      Effect.gen(function* () {
        const { version } = yield* resolveConvexPackage(FIXTURE_DIR);
        expect(SUPPORTED_CONVEX_VERSIONS).toContain(version);
      }),
    unit,
  );
});
