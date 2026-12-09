// Exploration: the push request of an app that `Convex.Functions` gets by
// name: `modules` with `Convex.Module` classes, one of them a Node.js module,
// and `schema`, `crons` and `http`. No backend is called here.
import * as Convex from "@alchemy.run/convex";
import {
  buildPushRequest,
  type PushRequest,
} from "@alchemy.run/convex/internal/bundle/pushRequest";
import { folderPushRequest, writeGeneratedApp } from "@alchemy.run/convex/internal/layers/folder";
import {
  type AppInput,
  describeModules,
  isAnyModule,
  type ModulesSpec,
} from "@alchemy.run/convex/internal/layers/modules";
import { rolldownPushRequest } from "@alchemy.run/convex/internal/layers/rolldown";
import { expect, layer } from "@alchemy.run/test";
import { PlatformServices } from "alchemy/Util/PlatformServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { AppCrons } from "./fixtures/effect-modules/src/crons.ts";
import { DigestModule } from "./fixtures/effect-modules/src/digest.ts";
import { AppHttp } from "./fixtures/effect-modules/src/http.ts";
import {
  BothDays,
  HalfSecond,
  QueryJob,
  SameName,
  UnknownFunction,
  WithSeconds,
  WithZone,
  WrongArgs,
} from "./fixtures/effect-modules/src/invalid-crons.ts";
import {
  CountMessages,
  ImplementsAnotherModule,
  ImplementsListedElsewhere,
  ListsAnotherModule,
  ListsMore,
  NodeWithQuery,
} from "./fixtures/effect-modules/src/invalid.ts";
import { MessagesLive, MessagesModule } from "./fixtures/effect-modules/src/messages.live.ts";
import { Messages } from "./fixtures/effect-modules/src/messages.ts";
import { StatsModule } from "./fixtures/effect-modules/src/stats.ts";
import { BarrelModule } from "./fixtures/effect-modules/src/variants/barrel.ts";
import { HttpInNodeFile, NodeSide } from "./fixtures/effect-modules/src/variants/node-http.ts";
import { AnnotatedModule } from "./fixtures/effect-modules/src/variants/stack-annotated.ts";
import { StackedModule } from "./fixtures/effect-modules/src/variants/stack.ts";
import { TwoDefault, TwoNode } from "./fixtures/effect-modules/src/variants/two.ts";

const local = { tags: ["provider:convex", "local"], timeout: 180_000 };

const MODULES_DIR = `${import.meta.dirname}/fixtures/effect-modules`;

/** The app as the props of `Convex.Functions` name it, without a check of the names by the types. */
type App = Omit<AppInput, "modules"> & {
  readonly modules?: Readonly<Record<string, Convex.AnyFunctionModule>>;
};

const listed = (module: Convex.AnyFunctionModule) => module.functions.map((fn) => fn.path);

/** The whole fixture app: three modules of functions, the table, the jobs and the routes. */
const APP: App = {
  modules: { messages: MessagesModule, digest: DigestModule, "stats/channels": StatsModule },
  schema: [Messages],
  crons: AppCrons,
  http: AppHttp,
};

/** The spec of `app`, as if each Layer implemented exactly what its module lists. */
const specOf = (
  app: App,
  implemented: (module: Convex.AnyFunctionModule) => ReadonlyArray<string> = listed,
) =>
  describeModules({
    ...app,
    modules: Object.entries(app.modules ?? {}).map(([name, module]) => ({
      name,
      module,
      implemented: implemented(module),
    })),
  });

const backend = { url: "http://127.0.0.1:3210", adminKey: Redacted.make("not-a-key") };

/**
 * What the types of `Convex.Functions` and `Convex.Module` refuse. It is
 * never run: the check is that each marked line is an error.
 */
export const refusedByTheTypes = (): ReadonlyArray<unknown> => [
  // A module under its own name, and a name with a folder.
  Convex.Functions("Valid", {
    backend,
    modules: { messages: MessagesModule, "stats/channels": StatsModule },
    schema: [Messages],
    crons: AppCrons,
    http: AppHttp,
  }),
  Convex.Functions("HttpInModules", {
    backend,
    modules: {
      messages: MessagesModule,
      // @ts-expect-error the HTTP class is not a module of functions
      routes: AppHttp,
    },
  }),
  Convex.Functions("WrongName", {
    backend,
    modules: {
      // @ts-expect-error the paths of the class start with "messages:"
      stats: MessagesModule,
    },
  }),
  Convex.Functions("TwoNamesInOneClass", {
    backend,
    modules: {
      // @ts-expect-error the class also lists "stats:count"
      messages: ListsAnotherModule,
    },
  }),
  Convex.Functions("OneNameTwice", {
    backend,
    modules: {
      messages: MessagesModule,
      // @ts-expect-error an object has a key one time
      // oxlint-disable-next-line no-dupe-keys
      messages: MessagesModule,
    },
  }),
  Convex.Functions("ModuleAsHttp", {
    backend,
    // @ts-expect-error `http` takes the class made with `Convex.HttpModule`
    http: MessagesModule,
  }),
  Convex.Functions("TwoHttp", {
    backend,
    // @ts-expect-error `http` takes one class
    http: [AppHttp, AppHttp],
  }),
  Convex.Functions("SchemaInModules", {
    backend,
    modules: {
      // @ts-expect-error a table is not a module of functions
      schema: Messages,
    },
  }),
  class NoFunctions extends Convex.Module<NoFunctions>()(
    // @ts-expect-error a module lists at least one function
    { main: import.meta.url, functions: [] },
    Layer.empty,
  ) {},
  class NoLayerForAll extends Convex.Module<NoLayerForAll>()(
    { main: import.meta.url, functions: [CountMessages] },
    // @ts-expect-error the Layer does not provide the listed function
    MessagesLive,
  ) {},
];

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
    schema: request.appDefinition.schema?.source.length ?? 0,
    crons: sourceOf(request, "crons.js").length,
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

/** The schema of the fixture, as Convex exports it. */
const EXPORTED_SCHEMA = {
  tables: [
    {
      tableName: "messages",
      indexes: [{ indexDescriptor: "by_channel", fields: ["channel"] }],
      stagedDbIndexes: [],
      searchIndexes: [],
      stagedSearchIndexes: [],
      vectorIndexes: [],
      stagedVectorIndexes: [],
      documentType: {
        type: "object",
        value: {
          channel: { fieldType: { type: "string" }, optional: false },
          body: { fieldType: { type: "string" }, optional: false },
        },
      },
    },
  ],
  schemaValidation: true,
};

layer(PlatformServices)("convex push request from module classes", (it) => {
  it.effect(
    "modules of two runtimes get a bundle of their own file, and the schema and the jobs are written from data (rolldown and folder)",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const spec = yield* specOf(APP);
        expect(spec.modules.map((module) => [module.module, module.name, module.node])).toEqual([
          ["messages", "MessagesModule", false],
          ["digest", "DigestModule", true],
          ["stats/channels", "StatsModule", false],
        ]);
        // The schema and the jobs are plain data in the spec, and so in the props.
        expect(spec.schema?.tables).toEqual(["messages"]);
        expect(JSON.parse(spec.schema?.exported ?? "null")).toEqual(EXPORTED_SCHEMA);
        expect(spec.crons).toEqual({
          jobs: [
            {
              name: "tick",
              path: "messages:add",
              args: { channel: "cron", body: "tick" },
              schedule: { type: "interval", seconds: 1 },
            },
            {
              name: "weekly",
              path: "messages:add",
              args: { channel: "weekly", body: "monday" },
              schedule: { type: "cron", cron: "0 9 * * MON" },
            },
          ],
        });
        expect(spec.http).toEqual({ main: `${MODULES_DIR}/src/http.ts`, name: "AppHttp" });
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
        // The schema module imports nothing: it gives the exported text.
        expect(yield* text("schema.ts")).toBe(
          [
            `// The schema of the app, as Convex exports it. Alchemy made it from the tables at deploy.`,
            `const exported = ${JSON.stringify(spec.schema?.exported)};`,
            ``,
            `export default { export: () => exported };`,
            ``,
          ].join("\n"),
        );
        // The module of the jobs imports only `convex`.
        expect(yield* text("crons.ts")).toBe(
          [
            `import { cronJobs, makeFunctionReference } from "convex/server";`,
            `import { jsonToConvex } from "convex/values";`,
            ``,
            `const crons = cronJobs();`,
            `crons.interval("tick", {"seconds":1}, makeFunctionReference("messages:add"), jsonToConvex({"body":"tick","channel":"cron"}));`,
            `crons.cron("weekly", "0 9 * * MON", makeFunctionReference("messages:add"), jsonToConvex({"body":"monday","channel":"weekly"}));`,
            ``,
            `export default crons;`,
            ``,
          ].join("\n"),
        );
        expect(yield* text("http.ts")).toBe(
          [
            `import { AppHttp } from "../../../../../src/http.ts";`,
            ``,
            `export default AppHttp.serve();`,
            ``,
          ].join("\n"),
        );
        const folder = yield* folderPushRequest(input);
        const rolldown = yield* rolldownPushRequest({ ...input, name: "request-modules-rolldown" });
        for (const request of [folder, rolldown]) {
          expect(modulesOf(request)).toEqual([
            "isolate crons.js",
            "isolate http.js",
            "isolate messages.js",
            "isolate stats/channels.js",
            "node digest.js",
          ]);
          expect(request.appDefinition.schema?.path).toBe("schema.js");
          // The schema bundle is the exported text and little more.
          expect(request.appDefinition.schema?.source).toContain("by_channel");
          expect(request.appDefinition.schema?.source.length).toBeLessThan(2000);
          // No code of the app is in the bundle of the jobs.
          expect(sourceOf(request, "crons.js")).toContain("messages:add");
          expect(sourceOf(request, "crons.js")).not.toContain("MessagesModule");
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
          spec: yield* specOf({ modules: { barrel: BarrelModule } }),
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
          spec: yield* specOf({ modules: { stacked: StackedModule } }),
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
          spec: yield* specOf({ modules: { annotated: AnnotatedModule } }),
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
        const error = yield* specOf({
          modules: { two_default: TwoDefault, two_node: TwoNode },
        }).pipe(Effect.flip);
        expect(error.message).toContain(
          'holds the module "two_default" and the module "two_node", and only one of them runs in Node.js',
        );
        // Why: the unused class stays in the bundle of the other module.
        const spec: ModulesSpec = {
          modules: [
            {
              module: "two_default",
              main: `${MODULES_DIR}/src/variants/two.ts`,
              name: "TwoDefault",
              node: false,
              functions: [{ path: "two_default:echo", kind: "query" }],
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
    "a mismatch between the names, the lists and the Layers of the modules fails and names the function",
    () =>
      Effect.gen(function* () {
        const refused = (
          app: App,
          implemented?: (module: Convex.AnyFunctionModule) => ReadonlyArray<string>,
        ) =>
          specOf(app, implemented).pipe(
            Effect.flip,
            Effect.map((error) => `${error._tag}: ${error.message}`),
          );

        // A path of another module in the list. The types of `modules` refuse it first.
        expect(yield* refused({ modules: { messages: ListsAnotherModule } })).toContain(
          'InvalidConvexProject: The module "messages" lists "stats:count", but that path does not start with "messages:".',
        );
        // A class under a name that is not the one of its paths. The types refuse it first.
        expect(yield* refused({ modules: { other: MessagesModule } })).toContain(
          'The module "other" lists "messages:add", but that path does not start with "other:".',
        );
        // A name that Convex keeps for a file of its own.
        expect(yield* refused({ modules: { crons: MessagesModule } })).toContain(
          '"crons" cannot be the name of a Convex module',
        );
        // A Layer that implements a path of another module.
        expect(
          yield* refused({ modules: { messages: ImplementsAnotherModule } }, (module) => [
            ...listed(module),
            "stats:count",
          ]),
        ).toContain(
          'The Layer of the module "messages" implements "stats:count", which the module does not list. Its path names the module "stats"',
        );
        // A Layer that implements a path that another module serves.
        expect(
          yield* refused(
            { modules: { messages: MessagesModule, stats: ImplementsListedElsewhere } },
            (module) =>
              module === ImplementsListedElsewhere
                ? [...listed(module), "messages:add", "messages:list"]
                : listed(module),
          ),
        ).toContain(
          'The Layer of the module "stats" implements "messages:add", which the module does not list. The module "messages" lists it',
        );
        // A listed function that the Layer does not implement.
        expect(
          yield* refused({ modules: { messages: ListsMore } }, () => ["messages:add"]),
        ).toContain(
          'The module "messages" lists functions that its Layer does not implement: messages:list.',
        );
        // A Layer function that the module does not list.
        expect(
          yield* refused({ modules: { "stats/channels": StatsModule } }, (module) => [
            ...listed(module),
            "stats/channels:total",
          ]),
        ).toContain('implements "stats/channels:total", which the module does not list. Add');
        // A query in a Node.js module.
        expect(yield* refused({ modules: { peek: NodeWithQuery } })).toContain(
          "These are not actions: peek:first (query).",
        );
        expect(yield* refused({})).toContain("`modules` is empty");
      }),
    local,
  );

  it.effect(
    "a table listed two times, routes in a Node.js file, and a job that Convex cannot run fail and name the fault",
    () =>
      Effect.gen(function* () {
        const refused = (app: App) =>
          specOf(app).pipe(
            Effect.flip,
            Effect.map((error) => `${error._tag}: ${error.message}`),
          );
        const messages = { messages: MessagesModule };

        expect(yield* refused({ schema: [Messages, Messages] })).toContain(
          'InvalidConvexProject: `schema` lists two tables with the name "messages".',
        );
        // The routes run in the default runtime.
        expect(
          yield* refused({ modules: { node_side: NodeSide }, http: HttpInNodeFile }),
        ).toContain(
          'holds the module "node_side" and the HTTP module, and only one of them runs in Node.js',
        );

        // A job for a function that no module of the push serves.
        expect(yield* refused({ modules: messages, crons: UnknownFunction })).toContain(
          'The cron job "haunt" runs "ghost:run", and no module in `modules` lists that function.',
        );
        // The module that serves the function of the jobs is not in `modules`.
        expect(yield* refused({ crons: AppCrons })).toContain(
          'The cron job "tick" runs "messages:add", and no module in `modules` lists that function.',
        );
        expect(yield* refused({ modules: messages, crons: QueryJob })).toContain(
          'The cron job "read" runs "messages:list", which is a query.',
        );
        // What does not map onto the schedules of Convex.
        expect(yield* refused({ modules: messages, crons: HalfSecond })).toContain(
          'The cron job "fast" has an interval of',
        );
        expect(yield* refused({ modules: messages, crons: WithZone })).toContain(
          'The cron job "local" has a time zone.',
        );
        expect(yield* refused({ modules: messages, crons: WithSeconds })).toContain(
          'The cron job "precise" has a seconds field.',
        );
        expect(yield* refused({ modules: messages, crons: BothDays })).toContain(
          'The cron job "both" limits both the day of the month and the day of the week.',
        );
        // Convex refuses a name that it has already.
        const sameName = yield* refused({ modules: messages, crons: SameName });
        expect(sameName).toContain("`crons` cannot be made:");
        // The schema of the function refuses the arguments.
        const wrongArgs = yield* refused({ modules: messages, crons: WrongArgs });
        expect(wrongArgs).toContain("`crons` cannot be made:");
        yield* Effect.sync(() => console.log(`REFUSED ${JSON.stringify({ sameName, wrongArgs })}`));
      }),
    local,
  );

  it.effect(
    "sizes and build times of the mixed app",
    () =>
      Effect.gen(function* () {
        const input = { spec: yield* specOf(APP), rootDir: MODULES_DIR };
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
  // it. The test runs only when the first two are set. It measures the
  // modules of functions only: no class names the tables or the jobs.
  const outside = process.env.CONVEX_EXPLORE_MODULES_APP;
  const outsideFiles = process.env.CONVEX_EXPLORE_MODULE_FILES;
  if (outside !== undefined && outsideFiles !== undefined) {
    it.effect(
      "sizes and build times of the modules of an app outside the repository, next to hand-written folders",
      () =>
        Effect.gen(function* () {
          const modules: Record<string, Convex.AnyFunctionModule> = {};
          for (const file of outsideFiles.split(",")) {
            const exports: Readonly<Record<string, unknown>> = yield* Effect.promise(
              () => import(`${outside}/${file}`),
            );
            for (const value of Object.values(exports)) {
              if (!isAnyModule(value) || value.kind !== "functions") continue;
              const [first] = value.functions;
              if (first !== undefined)
                modules[first.path.slice(0, first.path.indexOf(":"))] = value;
            }
          }
          const input = { spec: yield* specOf({ modules }), rootDir: outside };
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
