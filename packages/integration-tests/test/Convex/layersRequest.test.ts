// Exploration: the push request of an app that has no `convex/` folder, only
// declarations and a Layer. No backend is called here.
import * as NodeFs from "node:fs";
import {
  buildPushRequest,
  type PushRequest,
} from "@alchemy.run/convex/internal/bundle/pushRequest";
import { discover, type EntrySpec, type Lookup } from "@alchemy.run/convex/internal/layers/entry";
import {
  filesPushRequest,
  folderPushRequest,
  writeGeneratedApp,
  writeGeneratedFiles,
} from "@alchemy.run/convex/internal/layers/folder";
import { rolldownPushRequest } from "@alchemy.run/convex/internal/layers/rolldown";
import { expect, layer } from "@alchemy.run/test";
import { PlatformServices } from "alchemy/Util/PlatformServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Stream from "effect/Stream";
import { files as catalogFiles } from "./fixtures/command-catalog/src/files.ts";
import * as BindingsApp from "./fixtures/effect-bindings-layers/src/app.ts";
import * as AppWithStats from "./fixtures/effect-layers/src/app-with-stats.ts";
import * as App from "./fixtures/effect-layers/src/app.ts";
import * as Catalog from "./fixtures/effect-layers/src/catalog.ts";
import * as Stack from "./fixtures/effect-layers/src/stack.ts";
import { CONVEX_CLI, EFFECT_BINDINGS_FIXTURE_DIR, EFFECT_FIXTURE_DIR } from "./support.ts";

const local = { tags: ["provider:convex", "local"], timeout: 180_000 };

const LAYERS_DIR = `${import.meta.dirname}/fixtures/effect-layers`;
const BINDINGS_LAYERS_DIR = `${import.meta.dirname}/fixtures/effect-bindings-layers`;
const CATALOG_DIR = `${import.meta.dirname}/fixtures/command-catalog`;

/** Every path that the fixture's Layer implements. The self-hosted test finds them by building the Layer. */
const IMPLEMENTED = [
  "messages:list",
  "messages:get",
  "messages:add",
  "messages:addThenFail",
  "messages:markDelivered",
  "messages:summarize",
  "messages:whoami",
];

const specOf = (lookup: Lookup) =>
  discover({
    main: NodeFs.realpathSync(`${LAYERS_DIR}/src/app.ts`),
    module: App,
    implemented: IMPLEMENTED,
    lookup,
    tables: lookup === "registry" ? [App.Messages] : undefined,
  });

/** The same app with a second module, `stats/channels`. */
const statsSpec = (lookup: Lookup) =>
  discover({
    main: NodeFs.realpathSync(`${LAYERS_DIR}/src/app-with-stats.ts`),
    module: AppWithStats,
    implemented: [...IMPLEMENTED, "stats/channels:count"],
    lookup,
    tables: lookup === "registry" ? [AppWithStats.Messages] : undefined,
  });

const bindingsSpec = (lookup: Lookup) =>
  discover({
    main: NodeFs.realpathSync(`${BINDINGS_LAYERS_DIR}/src/app.ts`),
    module: BindingsApp,
    implemented: ["outbox:publish"],
    lookup,
    tables: [],
  });

/** Not a key: the CLI calls no server when it only writes the request. */
const ADMIN_KEY = "push-request-test|not-a-key";

/** The request that the app's own CLI builds in `appDir`. Copied from pushRequest.test.ts. */
const requestFromCli = Effect.fn(function* (appDir: string, cli: string = CONVEX_CLI) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: "alchemy-convex-layers-request-" });
  const file = path.join(dir, "request");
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
      cli,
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

const textOf = (request: PushRequest) => JSON.stringify({ adminKey: ADMIN_KEY, ...request });

const modulesOf = (request: PushRequest) =>
  request.appDefinition.changedModules
    .map((module) => `${module.environment} ${module.path}`)
    .filter((module) => !module.includes(" _deps/"))
    .toSorted((a, b) => (a < b ? -1 : a > b ? 1 : 0));

// The clock of a test does not move, so the time is read from the process.
const now = Effect.sync(() => performance.now());

const timed = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const start = yield* now;
    const value = yield* effect;
    return { value, ms: Math.round((yield* now) - start) };
  });

const sizeOf = (request: PushRequest) => ({
  bytes: textOf(request).length,
  modules: request.appDefinition.changedModules.length,
  sources: new Set(
    request.appDefinition.changedModules.flatMap(
      (module) =>
        (JSON.parse(module.sourceMap ?? `{"sources":[]}`) as { sources: Array<string> }).sources,
    ),
  ).size,
  code: request.appDefinition.changedModules.reduce(
    (sum, module) => sum + module.source.length,
    request.appDefinition.schema?.source.length ?? 0,
  ),
  sourceMaps: request.appDefinition.changedModules.reduce(
    (sum, module) => sum + (module.sourceMap?.length ?? 0),
    request.appDefinition.schema?.sourceMap?.length ?? 0,
  ),
});

layer(PlatformServices)("convex push request from declarations and a Layer", (it) => {
  for (const lookup of ["exports", "registry"] as const) {
    it.effect(
      `approach A (${lookup}): the generated folder gives the request that convex deploy builds from it`,
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const spec = yield* specOf(lookup);
          const input = { spec, rootDir: LAYERS_DIR, name: `request-${lookup}` };
          const appDir = yield* writeGeneratedApp(input);
          expect((yield* fs.readDirectory(`${appDir}/convex`)).toSorted()).toEqual([
            "messages.ts",
            "schema.ts",
          ]);
          const fromCli = yield* requestFromCli(appDir);
          const request = yield* buildPushRequest({ appDir });
          expect(textOf(request) === fromCli).toBe(true);
          expect(modulesOf(request)).toEqual(["isolate messages.js"]);
          expect(request.appDefinition.schema?.path).toBe("schema.js");
        }),
      local,
    );

    it.effect(
      `approach C (${lookup}): rolldown gives a request with the same modules`,
      () =>
        Effect.gen(function* () {
          const spec = yield* specOf(lookup);
          const request = yield* rolldownPushRequest({
            spec,
            rootDir: LAYERS_DIR,
            name: `request-rolldown-${lookup}`,
          });
          expect(modulesOf(request)).toEqual(["isolate messages.js"]);
          expect(request.appDefinition.schema?.path).toBe("schema.js");
          expect(request.appDefinition.definition.path).toBe("convex.config.js");
        }),
      local,
    );
  }

  it.effect(
    "two modules share code through _deps chunks (A and C)",
    () =>
      Effect.gen(function* () {
        const spec = yield* statsSpec("exports");
        const input = { spec, rootDir: LAYERS_DIR, name: "request-stats" };
        const appDir = yield* writeGeneratedApp(input);
        const folder = yield* buildPushRequest({ appDir });
        expect(textOf(folder) === (yield* requestFromCli(appDir))).toBe(true);
        const rolldown = yield* rolldownPushRequest({ ...input, name: "request-stats-rolldown" });
        for (const request of [folder, rolldown]) {
          expect(modulesOf(request)).toEqual(["isolate messages.js", "isolate stats/channels.js"]);
          expect(
            request.appDefinition.changedModules.some((module) => module.path.startsWith("_deps/")),
          ).toBe(true);
        }
      }),
    local,
  );

  it.effect(
    "an entry module that exports one catalog needs no export scan (A and C)",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const main = NodeFs.realpathSync(`${LAYERS_DIR}/src/catalog.ts`);
        const implemented = [...IMPLEMENTED, "stats/channels:count"];
        const spec = yield* discover({
          main,
          module: Catalog,
          implemented,
          lookup: "catalog",
          tables: undefined,
        });
        const input = { spec, rootDir: LAYERS_DIR, name: "request-catalog-entry" };
        const appDir = yield* writeGeneratedApp(input);
        expect(yield* fs.readFileString(`${appDir}/convex/stats/channels.ts`)).toBe(
          [
            `import * as Convex from "@alchemy.run/convex/Server";`,
            `import catalog from "../../../../../../src/catalog.ts";`,
            ``,
            `export const count = Convex.serve(catalog.functions[7], catalog.layer);`,
            ``,
          ].join("\n"),
        );
        const folder = yield* buildPushRequest({ appDir });
        expect(textOf(folder) === (yield* requestFromCli(appDir))).toBe(true);
        const rolldown = yield* rolldownPushRequest({ ...input, name: "request-catalog-rolldown" });
        for (const request of [folder, rolldown]) {
          expect(modulesOf(request)).toEqual(["isolate messages.js", "isolate stats/channels.js"]);
          expect(request.appDefinition.schema?.path).toBe("schema.js");
        }
        // A declaration in the list that the Layer does not implement, and the reverse, both fail.
        for (const paths of [IMPLEMENTED, [...implemented, "other:one"]]) {
          const error = yield* discover({
            main,
            module: Catalog,
            implemented: paths,
            lookup: "catalog",
            tables: undefined,
          }).pipe(Effect.flip);
          expect(error._tag).toBe("InvalidConvexProject");
        }
      }),
    local,
  );

  it.effect(
    "an entry module that also declares infrastructure does not give a module for the Convex runtime (A and C)",
    () =>
      Effect.gen(function* () {
        const spec = yield* discover({
          main: NodeFs.realpathSync(`${LAYERS_DIR}/src/stack.ts`),
          module: Stack,
          implemented: IMPLEMENTED,
          lookup: "exports",
          tables: undefined,
        });
        const input = { spec, rootDir: LAYERS_DIR, name: "request-stack" };
        // esbuild resolves every import before it removes unused code, and
        // the deploy-time code imports `node:` modules.
        const folder = yield* folderPushRequest(input).pipe(Effect.flip);
        expect(folder._tag).toBe("BundleFailed");
        expect(folder.message).toContain('Could not resolve "node:');
        // rolldown builds it, but the top-level calls of the entry module
        // (the container, the Functions resource) stay, with their imports.
        // The backend refuses the module: see the self-hosted test.
        const rolldown = yield* rolldownPushRequest({ ...input, name: "request-stack-rolldown" });
        const [module] = rolldown.appDefinition.changedModules;
        expect(module?.source).toMatch(/^import "node:crypto";/);
        expect(module?.source).toContain("Docker.Container");
      }),
    local,
  );

  it.effect(
    "a Node.js action that binds a queue builds as a node module (A and C)",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const spec = yield* bindingsSpec("exports");
        const input = { spec, rootDir: BINDINGS_LAYERS_DIR, name: "request-bindings" };
        const appDir = yield* writeGeneratedApp(input);
        expect(yield* fs.readFileString(`${appDir}/convex/outbox.ts`)).toMatch(/^"use node";\n/);
        const folder = yield* buildPushRequest({ appDir });
        expect(modulesOf(folder)).toEqual(["node outbox.js"]);
        expect(textOf(folder) === (yield* requestFromCli(appDir))).toBe(true);

        const rolldown = yield* rolldownPushRequest({
          ...input,
          name: "request-bindings-rolldown",
        });
        expect(modulesOf(rolldown)).toEqual(["node outbox.js"]);
      }),
    local,
  );

  it.effect(
    "a module with a Node.js action and a query is refused",
    () =>
      Effect.gen(function* () {
        const spec = yield* specOf("exports");
        const mixed: EntrySpec = {
          ...spec,
          functions: spec.functions.map((fn) =>
            fn.path === "messages:summarize" ? { ...fn, node: true } : fn,
          ),
        };
        const error = yield* folderPushRequest({
          spec: mixed,
          rootDir: LAYERS_DIR,
          name: "request-mixed",
        }).pipe(Effect.flip);
        expect(error._tag).toBe("InvalidConvexProject");
        expect(error.message).toContain("messages:list");
      }),
    local,
  );

  it.effect(
    "an app folder with a hand-written convex/ folder is refused",
    () =>
      Effect.gen(function* () {
        const spec = yield* specOf("exports");
        const input = { spec, rootDir: EFFECT_FIXTURE_DIR, name: "refused" };
        const folder = yield* folderPushRequest(input).pipe(Effect.flip);
        const rolldown = yield* rolldownPushRequest(input).pipe(Effect.flip);
        for (const error of [folder, rolldown]) {
          expect(error._tag).toBe("InvalidConvexProject");
          expect(error.message).toContain("convex");
        }
      }),
    local,
  );

  it.effect(
    "approach D: the files of a command catalog, with a component, give the request that convex deploy builds from them",
    () =>
      Effect.gen(function* () {
        const input = { rootDir: CATALOG_DIR, name: "request-catalog" };
        const appDir = yield* writeGeneratedFiles(input, () => Effect.succeed(catalogFiles()));
        const request = yield* buildPushRequest({ appDir });
        expect(textOf(request) === (yield* requestFromCli(appDir))).toBe(true);
        // The app has only the module that calls the component.
        expect(modulesOf(request)).toEqual(["isolate probe.js"]);
        expect(request.appDefinition.schema).toBeNull();
        expect(request.appDefinition.dependencies).toEqual(["catalog"]);
        const [component] = request.componentDefinitions;
        expect(request.componentDefinitions).toHaveLength(1);
        expect(component?.definitionPath).toBe("catalog");
        expect(component?.schema?.path).toBe("schema.js");
        expect(
          component?.functions
            .map((module) => module.path)
            .filter((path) => !path.startsWith("_deps/"))
            .toSorted(),
        ).toEqual(["notes.js", "stats.js"]);
        // The same record through the entry that `Convex.Functions` calls.
        const again = yield* filesPushRequest({ ...input, files: catalogFiles() });
        expect(textOf(again) === textOf(request)).toBe(true);
      }),
    local,
  );

  // A folder outside the repository with a catalog app: a `package.json`
  // that lists `convex`, its own `node_modules`, and a `files.ts` that
  // exports `files()`. The test runs only when it is set.
  const outside = process.env.CONVEX_EXPLORE_CATALOG_APP;
  if (outside !== undefined) {
    it.effect(
      "approach D: the files of a catalog app outside the repository give the request that its convex deploy builds",
      () =>
        Effect.gen(function* () {
          const app: { readonly files: () => Record<string, string> } = yield* Effect.promise(
            () => import(`${outside}/files.ts`),
          );
          const input = { rootDir: outside, name: "request-catalog" };
          const appDir = yield* writeGeneratedFiles(input, () => Effect.succeed(app.files()));
          const { value: request, ms } = yield* timed(buildPushRequest({ appDir }));
          const fromCli = yield* requestFromCli(appDir, `${outside}/node_modules/.bin/convex`);
          expect(textOf(request) === fromCli).toBe(true);
          yield* Effect.sync(() =>
            console.log(
              `OUTSIDE ${JSON.stringify({
                ms,
                bytes: textOf(request).length,
                app: modulesOf(request),
                components: request.componentDefinitions.map((component) => ({
                  path: component.definitionPath,
                  schema: component.schema?.path,
                  functions: component.functions.map((module) => module.path),
                })),
              })}`,
            ),
          );
        }),
      local,
    );
  }

  it.effect(
    "sizes and build times, next to the hand-written folder",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        // A folder to write the numbers and the requests to, to compare them by hand.
        const out = process.env.CONVEX_EXPLORE_OUT;
        const rows: Record<string, unknown> = {};
        const measure = Effect.fn(function* <E, R>(
          name: string,
          build: Effect.Effect<PushRequest, E, R>,
        ) {
          // The first run pays for loading the bundler.
          const first = yield* timed(build);
          const { value, ms } = yield* timed(build);
          rows[name] = { firstMs: first.ms, ms, ...sizeOf(value) };
          if (out !== undefined) {
            yield* fs.writeFileString(
              `${out}/${name.replaceAll(/[^A-Za-z0-9]+/g, "-")}.json`,
              textOf(value),
            );
          }
        });
        yield* measure(
          "hand-written convex/ (today)",
          buildPushRequest({ appDir: EFFECT_FIXTURE_DIR }),
        );
        yield* measure(
          "bindings: hand-written convex/ (today)",
          buildPushRequest({ appDir: EFFECT_BINDINGS_FIXTURE_DIR }),
        );
        const bindings = {
          spec: yield* bindingsSpec("exports"),
          rootDir: BINDINGS_LAYERS_DIR,
          name: "measure-bindings",
        };
        yield* measure("bindings: A folder (exports)", folderPushRequest(bindings));
        yield* measure(
          "bindings: C rolldown (exports)",
          rolldownPushRequest({ ...bindings, name: "measure-bindings-rolldown" }),
        );
        for (const lookup of ["exports", "registry"] as const) {
          const spec = yield* specOf(lookup);
          yield* measure(
            `A folder (${lookup})`,
            folderPushRequest({ spec, rootDir: LAYERS_DIR, name: `measure-${lookup}` }),
          );
          yield* measure(
            `C rolldown (${lookup})`,
            rolldownPushRequest({ spec, rootDir: LAYERS_DIR, name: `measure-rolldown-${lookup}` }),
          );
        }
        yield* Effect.sync(() => console.log(`MEASURED ${JSON.stringify(rows, null, 2)}`));
        if (out !== undefined) {
          yield* fs.writeFileString(`${out}/measured.json`, `${JSON.stringify(rows, null, 2)}\n`);
        }
      }),
    local,
  );
});
