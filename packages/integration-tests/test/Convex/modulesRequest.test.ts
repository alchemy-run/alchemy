// Exploration: the push request of an app whose modules are `Convex.Module`
// classes, one of them a Node.js module. No backend is called here.
import {
  buildPushRequest,
  type PushRequest,
} from "@alchemy.run/convex/internal/bundle/pushRequest";
import { folderPushRequest, writeGeneratedApp } from "@alchemy.run/convex/internal/layers/folder";
import { describeModules, type ModulesSpec } from "@alchemy.run/convex/internal/layers/modules";
import { rolldownPushRequest } from "@alchemy.run/convex/internal/layers/rolldown";
import { type AnyModule, isModule } from "@alchemy.run/convex/Module";
import { expect, layer } from "@alchemy.run/test";
import { PlatformServices } from "alchemy/Util/PlatformServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { DigestModule } from "./fixtures/effect-modules/src/digest.ts";
import {
  ImplementsAnotherModule,
  ImplementsListedElsewhere,
  ListsAnotherModule,
  ListsMore,
  NodeWithQuery,
  NodeWithTable,
  SecondMessages,
} from "./fixtures/effect-modules/src/invalid.ts";
import { MessagesModule } from "./fixtures/effect-modules/src/messages.live.ts";
import { StatsModule } from "./fixtures/effect-modules/src/stats.ts";
import { BarrelModule } from "./fixtures/effect-modules/src/variants/barrel.ts";
import { AnnotatedModule } from "./fixtures/effect-modules/src/variants/stack-annotated.ts";
import { StackedModule } from "./fixtures/effect-modules/src/variants/stack.ts";
import { TwoDefault, TwoNode } from "./fixtures/effect-modules/src/variants/two.ts";

const local = { tags: ["provider:convex", "local"], timeout: 180_000 };

const MODULES_DIR = `${import.meta.dirname}/fixtures/effect-modules`;

const listed = (module: AnyModule) => module.functions.map((fn) => fn.path);

/** The spec of `modules`, as if each Layer implemented exactly what its module lists. */
const specOf = (modules: ReadonlyArray<AnyModule>) =>
  describeModules(modules.map((module) => ({ module, implemented: listed(module) })));

const modulesOf = (request: PushRequest) =>
  request.appDefinition.changedModules
    .map((module) => `${module.environment} ${module.path}`)
    .filter((module) => !module.includes(" _deps/"))
    .toSorted((a, b) => (a < b ? -1 : a > b ? 1 : 0));

const IMPORT = /(?:^|[;\n])\s*import\s*(?:[^"';]*?from\s*)?["']([^"']+)["']/g;

/** Every package or built-in that the code for `environment` imports, chunks and schema included. */
const importsOf = (request: PushRequest, environment: "isolate" | "node") => {
  const sources = [
    ...request.appDefinition.changedModules.filter((module) => module.environment === environment),
    ...(environment === "isolate" && request.appDefinition.schema !== null
      ? [request.appDefinition.schema]
      : []),
  ];
  const found = new Set<string>();
  for (const { source } of sources) {
    for (const match of source.matchAll(IMPORT)) {
      const specifier = match[1];
      if (specifier !== undefined && !specifier.startsWith(".")) found.add(specifier);
    }
  }
  return [...found].toSorted();
};

const sourceOf = (request: PushRequest, path: string) =>
  request.appDefinition.changedModules.find((module) => module.path === path)?.source ?? "";

// The clock of a test does not move, so the time is read from the process.
const now = Effect.sync(() => performance.now());

const timed = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const start = yield* now;
    const value = yield* effect;
    return { value, ms: Math.round((yield* now) - start) };
  });

const sizeOf = (request: PushRequest) => {
  const all = [
    ...request.appDefinition.changedModules,
    ...(request.appDefinition.schema === null ? [] : [request.appDefinition.schema]),
  ];
  return {
    bytes: JSON.stringify(request).length,
    modules: modulesOf(request),
    files: request.appDefinition.changedModules.length,
    code: all.reduce((sum, module) => sum + module.source.length, 0),
    sourceMaps: all.reduce((sum, module) => sum + (module.sourceMap?.length ?? 0), 0),
  };
};

/** The second of two builds: the first pays for loading the bundler. */
const measure = <E, R>(build: Effect.Effect<PushRequest, E, R>) =>
  Effect.gen(function* () {
    const first = yield* timed(build);
    const { value, ms } = yield* timed(build);
    return { firstMs: first.ms, ms, ...sizeOf(value) };
  });

layer(PlatformServices)("convex push request from module classes", (it) => {
  it.effect(
    "a default-runtime module and a Node.js module each get a bundle of their own (rolldown and folder)",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const spec = yield* specOf([MessagesModule, DigestModule, StatsModule]);
        expect(spec.modules.map((module) => [module.module, module.name, module.node])).toEqual([
          ["messages", "MessagesModule", false],
          ["digest", "DigestModule", true],
          ["stats/channels", "StatsModule", false],
        ]);
        const input = { spec, rootDir: MODULES_DIR, name: "request-modules" };
        const appDir = yield* writeGeneratedApp(input);
        const text = (file: string) => fs.readFileString(`${appDir}/convex/${file}`);
        expect(yield* text("messages.ts")).toBe(
          [
            `import { MessagesModule } from "../../../../../src/messages.live.ts";`,
            ``,
            `export const add = MessagesModule.serve("add");`,
            `export const list = MessagesModule.serve("list");`,
            ``,
          ].join("\n"),
        );
        expect(yield* text("digest.ts")).toBe(
          [
            `"use node";`,
            ``,
            `import { DigestModule } from "../../../../../src/digest.ts";`,
            ``,
            `export const sha256 = DigestModule.serve("sha256");`,
            ``,
          ].join("\n"),
        );
        // Only the module that lists a table is imported for the schema.
        expect(yield* text("schema.ts")).toBe(
          [
            `import * as Convex from "@alchemy.run/convex/Server";`,
            `import { MessagesModule as module0 } from "../../../../../src/messages.live.ts";`,
            ``,
            `export default Convex.schema(...module0.tables);`,
            ``,
          ].join("\n"),
        );
        const folder = yield* folderPushRequest(input);
        const rolldown = yield* rolldownPushRequest({ ...input, name: "request-modules-rolldown" });
        for (const request of [folder, rolldown]) {
          expect(modulesOf(request)).toEqual([
            "isolate messages.js",
            "isolate stats/channels.js",
            "node digest.js",
          ]);
          expect(request.appDefinition.schema?.path).toBe("schema.js");
          // The code of the Node.js module is in no bundle of the default runtime.
          expect(importsOf(request, "isolate")).toEqual([]);
          expect(importsOf(request, "node")).toEqual(["node:crypto"]);
          // `main: import.meta.url` is gone where the runtime throws on it.
          expect(sourceOf(request, "messages.js")).not.toContain("import.meta.url");
          expect(sourceOf(request, "digest.js")).toContain("import.meta.url");
        }
        // The builder as `convex deploy` runs it keeps `import.meta.url`, and
        // the backend refuses that module. So the folder way is not the CLI's
        // request for module classes.
        const asTheCli = yield* buildPushRequest({ appDir });
        expect(sourceOf(asTheCli, "messages.js")).toContain("main: import.meta.url");
      }),
    local,
  );

  it.effect(
    "a module file that imports the package root: rolldown leaves the deploy-time code out, esbuild fails",
    () =>
      Effect.gen(function* () {
        const input = {
          spec: yield* specOf([BarrelModule]),
          rootDir: MODULES_DIR,
          name: "request-barrel",
        };
        const rolldown = yield* rolldownPushRequest({ ...input, name: "request-barrel-rolldown" });
        expect(modulesOf(rolldown)).toEqual(["isolate barrel.js"]);
        expect(importsOf(rolldown, "isolate")).toEqual([]);
        // esbuild resolves every import before it removes unused code.
        const folder = yield* folderPushRequest(input).pipe(Effect.flip);
        expect(folder._tag).toBe("BundleFailed");
        expect(folder.message).toContain('Could not resolve "node:');
      }),
    local,
  );

  it.effect(
    "a module file that also holds the stack: the stack stays in the bundle unless its calls are marked pure",
    () =>
      Effect.gen(function* () {
        const input = {
          spec: yield* specOf([StackedModule]),
          rootDir: MODULES_DIR,
          name: "request-stack",
        };
        const plain = yield* rolldownPushRequest(input);
        // The call of `Alchemy.Stack` and the calls in its arguments stay,
        // with the providers and the CLI code that they import.
        expect(sourceOf(plain, "stacked.js")).toContain("providers()");
        expect(importsOf(plain, "isolate")).toContain("node:crypto");
        // Marking the app's package as pure removes the `Stack` call, and
        // keeps the calls in its arguments.
        const pure = yield* rolldownPushRequest({
          ...input,
          name: "request-stack-pure",
          pure: ["convex-effect-modules-fixture"],
        });
        expect(sourceOf(pure, "stacked.js")).toContain("providers()");
        expect(importsOf(pure, "isolate")).toContain("node:crypto");
        yield* Effect.sync(() =>
          console.log(
            `STACK ${JSON.stringify({ bytes: sizeOf(plain).bytes, imports: importsOf(plain, "isolate") })}`,
          ),
        );

        // With `/* @__PURE__ */` on the stack and on each call in its arguments.
        const annotated = yield* rolldownPushRequest({
          spec: yield* specOf([AnnotatedModule]),
          rootDir: MODULES_DIR,
          name: "request-stack-annotated",
        });
        expect(importsOf(annotated, "isolate")).toEqual([]);
        expect(sourceOf(annotated, "annotated.js")).not.toContain("providers()");
      }),
    local,
  );

  it.effect(
    "a Node.js module and a default-runtime module in one file are refused",
    () =>
      Effect.gen(function* () {
        const error = yield* specOf([TwoDefault, TwoNode]).pipe(Effect.flip);
        expect(error.message).toContain('"two_default" and "two_node" are in the same file');
        // Why: the unused class stays in the bundle of the other module.
        const spec: ModulesSpec = {
          modules: [
            {
              module: "two_default",
              main: `${MODULES_DIR}/src/variants/two.ts`,
              name: "TwoDefault",
              node: false,
              functions: [{ path: "two_default:echo", kind: "query" }],
              tables: [],
            },
          ],
        };
        const input = { spec, rootDir: MODULES_DIR, name: "request-two" };
        for (const pure of [[], ["convex-effect-modules-fixture"]]) {
          const rolldown = yield* rolldownPushRequest({ ...input, pure });
          expect(importsOf(rolldown, "isolate")).toEqual(["node:crypto"]);
        }
        const folder = yield* folderPushRequest(input).pipe(Effect.flip);
        expect(folder.message).toContain('Could not resolve "node:crypto"');
      }),
    local,
  );

  it.effect(
    "a mismatch between the modules, their lists and their Layers fails and names the function",
    () =>
      Effect.gen(function* () {
        const refused = (
          modules: ReadonlyArray<AnyModule>,
          implemented: (module: AnyModule) => ReadonlyArray<string> = listed,
        ) =>
          describeModules(
            modules.map((module) => ({ module, implemented: implemented(module) })),
          ).pipe(
            Effect.flip,
            Effect.map((error) => `${error._tag}: ${error.message}`),
          );

        // A path of another module in the list.
        expect(yield* refused([ListsAnotherModule])).toContain(
          'InvalidConvexProject: The module "messages" lists "stats:count", but that path does not start with "messages:".',
        );
        // A Layer that implements a path of another module.
        expect(
          yield* refused([ImplementsAnotherModule], (module) => [...listed(module), "stats:count"]),
        ).toContain(
          'The Layer of the module "messages" implements "stats:count", which the module does not list. Its path names the module "stats"',
        );
        // A Layer that implements a path that another module serves.
        expect(
          yield* refused([MessagesModule, ImplementsListedElsewhere], (module) =>
            module === ImplementsListedElsewhere
              ? [...listed(module), "messages:add", "messages:list"]
              : listed(module),
          ),
        ).toContain(
          'The Layer of the module "stats" implements "messages:add", which the module does not list. The module "messages" lists it',
        );
        // Two modules for the same paths.
        expect(yield* refused([MessagesModule, SecondMessages])).toContain(
          "Both list messages:add, messages:list.",
        );
        // A listed function that the Layer does not implement.
        expect(yield* refused([ListsMore], () => ["messages:add"])).toContain(
          'The module "messages" lists functions that its Layer does not implement: messages:list.',
        );
        // A Layer function that the module does not list.
        expect(
          yield* refused([StatsModule], (module) => [...listed(module), "stats/channels:total"]),
        ).toContain('implements "stats/channels:total", which the module does not list. Add');
        // A query in a Node.js module.
        expect(yield* refused([NodeWithQuery])).toContain(
          "These are not actions: peek:first (query).",
        );
        // A table in a Node.js module.
        expect(yield* refused([NodeWithTable], () => ["peek:touch"])).toContain(
          'The Node.js module "peek" lists the tables messages.',
        );
        expect(yield* refused([])).toContain("`modules` is empty");
      }),
    local,
  );

  it.effect(
    "sizes and build times of the mixed app",
    () =>
      Effect.gen(function* () {
        const spec = yield* specOf([MessagesModule, DigestModule, StatsModule]);
        const input = { spec, rootDir: MODULES_DIR };
        const rows = {
          rolldown: yield* measure(rolldownPushRequest({ ...input, name: "measure-rolldown" })),
          folder: yield* measure(folderPushRequest({ ...input, name: "measure-folder" })),
        };
        yield* Effect.sync(() => console.log(`MEASURED ${JSON.stringify(rows, null, 2)}`));
      }),
    local,
  );

  // An app outside the repository: its folder, the files in it that export
  // `Convex.Module` classes, and folders of hand-written apps to put next to
  // it. The test runs only when the first two are set.
  const outside = process.env.CONVEX_EXPLORE_MODULES_APP;
  const outsideFiles = process.env.CONVEX_EXPLORE_MODULE_FILES;
  if (outside !== undefined && outsideFiles !== undefined) {
    it.effect(
      "sizes and build times of an app outside the repository, next to hand-written folders",
      () =>
        Effect.gen(function* () {
          const modules: Array<AnyModule> = [];
          for (const file of outsideFiles.split(",")) {
            const exports: Readonly<Record<string, unknown>> = yield* Effect.promise(
              () => import(`${outside}/${file}`),
            );
            modules.push(...Object.values(exports).filter(isModule));
          }
          const input = { spec: yield* specOf(modules), rootDir: outside };
          const rows: Record<string, unknown> = {
            rolldown: yield* measure(rolldownPushRequest({ ...input, name: "measure-rolldown" })),
            folder: yield* measure(folderPushRequest({ ...input, name: "measure-folder" })),
          };
          for (const appDir of (process.env.CONVEX_EXPLORE_HANDWRITTEN_APPS ?? "")
            .split(",")
            .filter((dir) => dir !== "")) {
            rows[`hand-written ${appDir}`] = yield* measure(buildPushRequest({ appDir }));
          }
          yield* Effect.sync(() => console.log(`OUTSIDE ${JSON.stringify(rows, null, 2)}`));
        }),
      local,
    );
  }
});
