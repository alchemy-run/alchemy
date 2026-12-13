// The push request of an app that `Convex.Functions` gets by name: `modules`
// with `Convex.Module` classes, one of them a Node.js module, and `schema`,
// `crons`, `http`, `auth`, `components`, `node` and `bundler`. No backend is
// called here.
import * as Convex from "@alchemy.run/convex";
import {
  buildPushRequest as deployRequest,
  type PushRequest,
} from "@alchemy.run/convex/internal/bundle/pushRequest";
import { moduleInputs } from "@alchemy.run/convex/internal/layers/memo";
import {
  type AppInput,
  type AppSpec,
  type ComponentInput,
  describeModules,
  packageDirOf,
} from "@alchemy.run/convex/internal/layers/modules";
import { expect, layer } from "@alchemy.run/test";
import { PlatformServices } from "alchemy/Util/PlatformServices";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import { folderPushRequest, writeGeneratedApp } from "./cli-reference/folder.ts";
import { buildPushRequest } from "./cli-reference/pushRequest.ts";
import { ADMIN_KEY, requestFromCli } from "./cli-reference/requestFromCli.ts";
import { Audit, AuditWithJob } from "./fixtures/effect-modules/src/audit/component.ts";
import { LogModule } from "./fixtures/effect-modules/src/audit/log.live.ts";
import { Append, Mark } from "./fixtures/effect-modules/src/audit/log.ts";
import { AuditedModule, Recent } from "./fixtures/effect-modules/src/audited.ts";
import { AppCrons } from "./fixtures/effect-modules/src/crons.ts";
import { DigestModule } from "./fixtures/effect-modules/src/digest.ts";
import { Counter, HitsModule, UntypedCounter } from "./fixtures/effect-modules/src/hits.ts";
import { AppHttp } from "./fixtures/effect-modules/src/http.ts";
import { IdentityModule } from "./fixtures/effect-modules/src/identity.ts";
import {
  BadName,
  BothDays,
  Ghost,
  HalfSecond,
  QueryJob,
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
import { AddMessage, Messages } from "./fixtures/effect-modules/src/messages.ts";
import { NamesModule } from "./fixtures/effect-modules/src/names.ts";
import { StatsModule } from "./fixtures/effect-modules/src/stats.ts";
import { BarrelModule } from "./fixtures/effect-modules/src/variants/barrel.ts";
import { HttpInNodeFile, NodeSide } from "./fixtures/effect-modules/src/variants/node-http.ts";
import { AnnotatedModule } from "./fixtures/effect-modules/src/variants/stack-annotated.ts";
import { StackedModule } from "./fixtures/effect-modules/src/variants/stack.ts";
import { TwoDefault, TwoNode } from "./fixtures/effect-modules/src/variants/two.ts";
import { EFFECT_FIXTURE_DIR } from "./support.ts";

const local = { tags: ["provider:convex", "local"], timeout: 120_000 };

const MODULES_DIR = `${import.meta.dirname}/fixtures/effect-modules`;

/** The request as the text that `convex deploy` writes. */
const textOf = (request: PushRequest) => JSON.stringify({ adminKey: ADMIN_KEY, ...request });

/** The shared chunks of a request: code that two modules of one runtime import. */
const chunksOf = (request: PushRequest) =>
  request.appDefinition.changedModules
    .map((module) => module.path)
    .filter((path) => path.startsWith("_deps/"));

/** The app as the props of `Convex.Functions` name it, without a check of the names by the types. */
type App = Omit<AppInput, "modules" | "components"> & {
  readonly modules?: Readonly<Record<string, Convex.AnyFunctionModule>>;
  readonly components?: ReadonlyArray<Convex.AnyComponent>;
};

const listed = (module: Convex.AnyFunctionModule) => module.functions.map((fn) => fn.path);

const inputsOf = (
  modules: Readonly<Record<string, Convex.AnyFunctionModule>>,
  implemented: (module: Convex.AnyFunctionModule) => ReadonlyArray<string>,
) =>
  Object.entries(modules).map(([name, module]) => ({
    name,
    module,
    implemented: implemented(module),
  }));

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
    modules: inputsOf(app.modules ?? {}, implemented),
    components: app.components?.map((component): ComponentInput =>
      Convex.isLocalComponent(component)
        ? {
            component,
            part: {
              modules: inputsOf(component.modules, implemented),
              schema: component.schema,
              crons: component.crons,
            },
          }
        : { component },
    ),
  });

const backend = { url: "http://127.0.0.1:3210", adminKey: Redacted.make("not-a-key") };

type Refusal = { readonly _tag: string; readonly message: string };

const rolldownPushRequest = (
  input: Parameters<typeof folderPushRequest>[0] & { readonly pure?: ReadonlyArray<string> },
) =>
  deployRequest({
    appDir: input.rootDir,
    spec: input.spec,
    ...(input.pure ? { pure: input.pure } : {}),
  });
/** The two builders of a push request, as one type. */
const BUILDERS: ReadonlyArray<
  (
    input: Parameters<typeof folderPushRequest>[0],
  ) => Effect.Effect<PushRequest, Refusal, FileSystem.FileSystem | Path.Path>
> = [folderPushRequest, rolldownPushRequest];

/** The tag and the message of the error that `effect` fails with. */
const refusal = <A, E extends Refusal, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.flip,
    Effect.map((error) => `${error._tag}: ${error.message}`),
  );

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
  Convex.Functions("JobForNoModule", {
    backend,
    modules: { messages: MessagesModule },
    crons: [
      Convex.cronJob("tick", Duration.minutes(1), AddMessage, { channel: "cron", body: "tick" }),
      // @ts-expect-error no module in `modules` lists "ghost:run"
      Convex.cronJob("haunt", Duration.minutes(1), Ghost),
    ],
  }),
  Convex.Functions("JobWithoutModules", {
    backend,
    crons: [
      // @ts-expect-error there is no `modules`, so no module lists "messages:add"
      Convex.cronJob("tick", Duration.minutes(1), AddMessage, { channel: "cron", body: "tick" }),
    ],
  }),
  // Two mounts of the same package, with or without its API type.
  Convex.Functions("ValidComponents", {
    backend,
    modules: { hits: HitsModule },
    components: [Counter, UntypedCounter] as const,
  }),
  Convex.Functions("InvalidComponent", {
    backend,
    // @ts-expect-error a module cannot be mounted as a component
    components: [MessagesModule],
  }),
  // The functions of a component have the types of its package.
  Convex.callMutation(Counter.api.public.add, { name: "hits", count: 1 }),
  // @ts-expect-error `count` is a number
  Convex.callMutation(Counter.api.public.add, { name: "hits", count: "1" }),
  // @ts-expect-error `count` of the component is a query
  Convex.callMutation(Counter.api.public.count, { name: "hits" }),
  // @ts-expect-error the component has no such function
  Counter.api.public.nothing,
  // Without the type of the package every path is taken, and no argument is checked.
  Convex.callMutation(UntypedCounter.api.public.add, { anything: true }),
  // A component that the app defines, next to one from a package.
  Convex.Functions("ValidLocalComponent", {
    backend,
    modules: { audited: AuditedModule },
    components: [Audit, Counter],
  }),
  Convex.Functions("InvalidJob", {
    backend,
    modules: { messages: MessagesModule },
    // @ts-expect-error a declaration has no schedule or job name
    crons: [AddMessage],
  }),
  // The app calls a function of such a component by its declaration.
  Audit.run(Append, { action: "messages:add", detail: "hello" }),
  // @ts-expect-error `detail` is a text
  Audit.run(Append, { action: "messages:add", detail: 1 }),
  // @ts-expect-error the app cannot call an internal function of a component
  Audit.run(Mark, { detail: "hello" }),
  // @ts-expect-error no module of the component lists "messages:add"
  Audit.run(AddMessage, { channel: "general", body: "hello" }),
  Layer.succeed(
    Recent,
    // @ts-expect-error a query cannot run a mutation of the component
    Effect.fn(function* () {
      yield* Audit.run(Append, { action: "messages:add", detail: "hello" });
      return [];
    }),
  ),
  Convex.Component("wrongName", {
    modules: {
      // @ts-expect-error the paths of the class start with "log:"
      journal: LogModule,
    },
  }),
  Convex.Component("wrongJob", {
    modules: { log: LogModule },
    crons: [
      // @ts-expect-error no module of the component lists "messages:add"
      Convex.cronJob("tick", Duration.minutes(1), AddMessage, { channel: "cron", body: "tick" }),
    ],
  }),
  Convex.Functions("AuthWithoutIssuer", {
    backend,
    modules: { identity: IdentityModule },
    auth: {
      providers: [
        // @ts-expect-error a custom JWT provider names its issuer
        { type: "customJwt", jwks: "data:text/plain,{}", algorithm: "RS256" },
      ],
    },
  }),
  Convex.Functions("AuthWithAnotherAlgorithm", {
    backend,
    modules: { identity: IdentityModule },
    auth: {
      providers: [
        // @ts-expect-error Convex takes RS256 and ES256
        {
          type: "customJwt",
          issuer: "https://issuer.example",
          jwks: Convex.environmentVariable("AUTH_JWKS"),
          algorithm: "HS256",
        },
      ],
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
    "requires a package above the module before inferring a root directory",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectoryScoped();
        const file = path.join(dir, "src", "module.ts");
        const error = yield* packageDirOf(file).pipe(Effect.flip);
        expect(error._tag).toBe("InvalidConvexProject");
        yield* fs.writeFileString(path.join(dir, "package.json"), "{}");
        expect(yield* packageDirOf(file)).toBe(dir);
      }),
    local,
  );

  it.effect(
    "a sibling source edit changes the push inputs and moving the checkout does not",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const inputs = Effect.fn(function* (body: string) {
          const dir = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
          const root = path.join(dir, "app");
          const main = path.join(dir, "http.ts");
          yield* fs.makeDirectory(root);
          yield* fs.writeFileString(main, body);
          return yield* moduleInputs(root, { modules: [], http: { name: "Routes", main } });
        });
        const first = yield* inputs("before");
        expect(yield* inputs("before")).toEqual(first);
        expect(yield* inputs("after")).not.toEqual(first);
      }),
    local,
  );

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
        expect(spec.http).toEqual({
          main: (yield* Path.Path).join(MODULES_DIR, "src", "http.ts"),
          name: "AppHttp",
        });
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
          // The modules of the default runtime share code through chunks.
          expect(chunksOf(request).length).toBeGreaterThan(0);
        }
        // Convex takes letters, digits, `_` and `.` in a module path, so the
        // chunks of Alchemy's bundler have a hex name.
        for (const chunk of chunksOf(rolldown)) {
          expect(chunk).toMatch(/^_deps\/(node\/)?[0-9a-f]+\.js$/);
        }
        // The generated folder is a whole Convex app: without the define, the
        // builder gives the request that `convex deploy` builds from it. That
        // request keeps `import.meta.url`, and the backend refuses the module.
        // The virtual build removes this deploy-time metadata.
        const asTheCli = yield* buildPushRequest({ appDir });
        expect(textOf(asTheCli) === (yield* requestFromCli(appDir))).toBe(true);
        expect(sourceOf(asTheCli, "messages.js")).toContain("main: import.meta.url");
      }),
    local,
  );

  it.effect(
    "an app folder with a hand-written convex/ folder is refused by the CLI reference and Rolldown",
    () =>
      Effect.gen(function* () {
        const spec = yield* specOf(APP);
        for (const build of BUILDERS) {
          const refused = yield* refusal(
            build({ spec, rootDir: EFFECT_FIXTURE_DIR, name: "refused" }),
          );
          expect(refused).toContain("InvalidConvexProject");
          expect(refused).toContain("/convex exists");
        }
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
        for (const pure of [[], ["convex-effect-modules-fixture"]]) {
          const error = yield* rolldownPushRequest({ ...input, pure }).pipe(Effect.flip);
          expect(error._tag).toBe("BundleFailed");
          expect(error.message).toContain("unresolved import");
        }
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
        const spec: AppSpec = {
          modules: [
            {
              module: "two_default",
              main: (yield* Path.Path).join(MODULES_DIR, "src", "variants/two.ts"),
              name: "TwoDefault",
              node: false,
              functions: [{ path: "two_default:echo", kind: "query" }],
            },
          ],
        };
        const input = { spec, rootDir: MODULES_DIR, name: "request-two" };
        for (const pure of [[], ["convex-effect-modules-fixture"]]) {
          const error = yield* rolldownPushRequest({ ...input, pure }).pipe(Effect.flip);
          expect(error.message).toContain("node:crypto");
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
        expect(yield* refused({ modules: { "notes/schema": MessagesModule } })).toContain(
          '"notes/schema" cannot be the name of a Convex module',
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
        // Convex refuses a name with a character outside ASCII.
        const badName = yield* refused({ modules: messages, crons: BadName });
        expect(badName).toContain("`crons` cannot be made:");
        // The schema of the function refuses the arguments.
        const wrongArgs = yield* refused({ modules: messages, crons: WrongArgs });
        expect(wrongArgs).toContain("`crons` cannot be made:");
      }),
    local,
  );

  it.effect(
    "the auth config preserves deployment environment references in a single module",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const auth: Convex.AuthConfig = {
          providers: [
            {
              type: "customJwt",
              issuer: "https://issuer.example",
              jwks: Convex.environmentVariable("AUTH_JWKS"),
              algorithm: "RS256",
              applicationID: "app",
            },
            { domain: Convex.environmentVariable("AUTH_DOMAIN"), applicationID: "convex" },
          ],
        };
        // `Convex.Functions` adds the config to the spec, where its outputs are resolved.
        const specWith = (config: Convex.AuthConfig) =>
          specOf({ modules: { identity: IdentityModule }, auth: config }).pipe(
            Effect.map((spec): AppSpec => ({ ...spec, auth: config })),
          );
        const input = { spec: yield* specWith(auth), rootDir: MODULES_DIR, name: "request-auth" };
        const appDir = yield* writeGeneratedApp(input);
        expect(yield* fs.readFileString(`${appDir}/convex/auth.config.ts`)).toBe(
          [
            "// `auth.config.ts` of the app. Alchemy wrote it from `auth` of `Convex.Functions`.",
            `export default {`,
            `  providers: [`,
            `    { "type": "customJwt", "issuer": "https://issuer.example", "jwks": process.env.AUTH_JWKS, "algorithm": "RS256", "applicationID": "app" },`,
            `    { "domain": process.env.AUTH_DOMAIN, "applicationID": "convex" },`,
            `  ],`,
            `};`,
            ``,
          ].join("\n"),
        );
        const folder = yield* folderPushRequest(input);
        const rolldown = yield* rolldownPushRequest({ ...input, name: "request-auth-rolldown" });
        for (const request of [folder, rolldown]) {
          expect(modulesOf(request)).toEqual(["isolate auth.config.js", "isolate identity.js"]);
          // As Convex's bundler: the auth config is the last module.
          expect(request.appDefinition.changedModules.at(-1)?.path).toBe("auth.config.js");
          const source = sourceOf(request, "auth.config.js");
          // The backend reads the variable: the bundle holds its name, and no import.
          expect(source).toContain("process.env.AUTH_JWKS");
          expect(source).toContain("https://issuer.example");
          expect(source).not.toContain("import");
        }
        // `convex deploy` builds the same request from the generated folder.
        const asTheCli = yield* buildPushRequest({ appDir });
        expect(textOf(asTheCli) === (yield* requestFromCli(appDir))).toBe(true);

        // What cannot be written after `process.env.`, and a value that is not a text.
        const dashed: Convex.AuthConfig = {
          providers: [{ domain: Convex.environmentVariable("AUTH-DOMAIN"), applicationID: "app" }],
        };
        const notText: Convex.AuthConfig = JSON.parse(
          `{"providers":[{"domain":"https://issuer.example","applicationID":7}]}`,
        );
        for (const build of BUILDERS) {
          const refused = (config: Convex.AuthConfig) =>
            refusal(specWith(config).pipe(Effect.flatMap((spec) => build({ ...input, spec }))));
          expect(yield* refused(dashed)).toContain(
            'InvalidConvexProject: "AUTH-DOMAIN" cannot be the name of an environment variable',
          );
          expect(yield* refused(notText)).toContain(
            '`applicationID` of the auth provider 1 is 7. It must be a text, or `Convex.environmentVariable("NAME")`.',
          );
        }
      }),
    local,
  );

  it.effect(
    "node and bundler options are respected or rejected explicitly",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const names = { names: NamesModule };
        const input = (app: App, name: string) =>
          specOf(app).pipe(Effect.map((spec) => ({ spec, rootDir: MODULES_DIR, name })));

        // The Node.js version and the source text in the maps: both builders.
        const versioned = yield* input(
          {
            modules: { ...names, messages: MessagesModule },
            node: { nodeVersion: "22" },
            bundler: { includeSourcesContent: true },
          },
          "request-options",
        );
        const plain = yield* input({ modules: { messages: MessagesModule } }, "request-plain");
        expect(yield* fs.readFileString(`${yield* writeGeneratedApp(versioned)}/convex.json`)).toBe(
          `${JSON.stringify({ node: { nodeVersion: "22" }, bundler: { includeSourcesContent: true } }, null, 2)}\n`,
        );
        for (const build of BUILDERS) {
          const request = yield* build(versioned);
          expect(request.nodeVersion).toBe("22");
          expect(request.nodeDependencies).toEqual([]);
          const map = (from: PushRequest) =>
            from.appDefinition.changedModules.find((module) => module.path === "messages.js")
              ?.sourceMap ?? "";
          expect(map(request)).toContain('"sourcesContent"');
          const without = yield* build(plain);
          expect(without.nodeVersion).toBe(undefined);
          expect(map(without)).not.toContain('"sourcesContent"');
        }

        // The memory of a Node.js action: the fixture has convex 1.49.0, which does not know it.
        const memory = yield* input(
          { modules: names, node: { defaultMemoryMb: 1024 } },
          "request-memory",
        );
        for (const build of BUILDERS) {
          expect(yield* refusal(build(memory))).toContain(
            "InvalidConvexProject: `node.defaultMemoryMb` needs convex 1.51.0 or later, and the app has convex 1.49.0.",
          );
        }
        expect(
          yield* specOf({ modules: names, node: { defaultMemoryMb: 0.5 } }).pipe(
            Effect.flip,
            Effect.map((error) => error.message),
          ),
        ).toBe("`node.defaultMemoryMb` must be an integer.");

        // A package that the bundle leaves out: both builders resolve the imported dependency.
        const external = yield* input(
          { modules: names, node: { externalPackages: ["camelcase"] } },
          "request-external",
        );
        const left = yield* folderPushRequest(external);
        expect(left.nodeDependencies).toEqual([{ name: "camelcase", version: "10.0.0" }]);
        expect(importsOf(left, "node")).toEqual(["camelcase"]);
        // Without the option the code of the package is in the bundle.
        const inside = yield* folderPushRequest(yield* input({ modules: names }, "request-inside"));
        expect(inside.nodeDependencies).toEqual([]);
        expect(importsOf(inside, "node")).toEqual([]);
        const virtual = yield* rolldownPushRequest(external);
        expect(virtual.nodeDependencies).toEqual(left.nodeDependencies);
        expect(importsOf(virtual, "node")).toEqual(["camelcase"]);
        // A package that the app does not depend on cannot be installed by Convex.
        const stranger = yield* input(
          { modules: names, node: { externalPackages: ["left-pad"] } },
          "request-stranger",
        );
        const strangerRefused = yield* refusal(rolldownPushRequest(stranger));
        expect(strangerRefused).toContain(
          "`node.externalPackages` lists left-pad, which cannot be left out of the bundle.",
        );
      }),
    local,
  );

  it.effect(
    "reordering components and scheduled jobs leaves the deployment spec unchanged",
    () =>
      Effect.gen(function* () {
        const modules = { messages: MessagesModule };
        const components = [AuditWithJob, Counter, UntypedCounter] as const;
        const mark = Convex.cronJob("mark", Duration.hours(1), AddMessage, {
          channel: "general",
          body: "mark",
        });
        // The app and the component may both have a job called "mark".
        const crons = [...AppCrons, mark] as const;
        const spec = yield* specOf({ modules, components, crons });
        expect(spec.components?.map((c) => c.name)).toEqual([
          "auditWithJob",
          "shardedCounter",
          "untypedCounter",
        ]);
        expect(spec.crons?.jobs.map((job) => job.name)).toEqual(["mark", "tick", "weekly"]);
        expect(
          yield* specOf({
            modules,
            components: components.toReversed(),
            crons: crons.toReversed(),
          }),
        ).toEqual(spec);
      }),
    local,
  );

  it.effect(
    "an app rejects duplicate mount names and each component checks its own job names",
    () =>
      Effect.gen(function* () {
        const modules = { messages: MessagesModule };
        const sameName = Convex.Component("audit", { from: Counter.from });
        expect(yield* refusal(specOf({ components: [Audit, sameName] }))).toContain(
          'Two components have the mount name "audit"',
        );
        expect(yield* refusal(specOf({ modules, crons: [...AppCrons, ...AppCrons] }))).toContain(
          "Cron identifier registered twice: tick",
        );
        const job = Convex.cronJob("mark", Duration.seconds(1), Mark, { detail: "job" });
        const audit = Convex.Component("audit", { modules: { log: LogModule }, crons: [job, job] });
        expect(yield* refusal(specOf({ components: [audit] }))).toContain(
          "Cron identifier registered twice: mark",
        );
      }),
    local,
  );

  it.effect(
    "the CLI reference and virtual module build both discover an npm component",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const spec = yield* specOf({
          modules: { hits: HitsModule },
          components: [Counter],
        });
        expect(spec.components).toEqual([
          { name: "shardedCounter", from: "@convex-dev/sharded-counter/convex.config" },
        ]);
        const input = { spec, rootDir: MODULES_DIR, name: "request-components" };
        const appDir = yield* writeGeneratedApp(input);
        expect(yield* fs.readFileString(`${appDir}/convex/convex.config.ts`)).toBe(
          [
            `import { defineApp } from "convex/server";`,
            `import component0 from "@convex-dev/sharded-counter/convex.config";`,
            ``,
            `const app = defineApp();`,
            `app.use(component0, { name: "shardedCounter" });`,
            ``,
            `export default app;`,
            ``,
          ].join("\n"),
        );
        const request = yield* folderPushRequest(input);
        expect(modulesOf(request)).toEqual(["isolate hits.js"]);
        expect(request.componentDefinitions.length).toBe(1);
        expect(request.appDefinition.dependencies.length).toBe(1);
        // The module of the app calls the component by reference: it holds no code of it.
        expect(sourceOf(request, "hits.js")).not.toContain("defineComponent");
        // `convex deploy` finds the same component in the generated folder,
        // and builds the same request from it.
        const asTheCli = yield* buildPushRequest({ appDir });
        expect(textOf(asTheCli) === (yield* requestFromCli(appDir))).toBe(true);

        const refused = (app: App) => refusal(specOf(app));
        const virtual = yield* rolldownPushRequest(input);
        expect(virtual.componentDefinitions).toHaveLength(1);
        expect(virtual.appDefinition.dependencies).toEqual(
          virtual.componentDefinitions.map((d) => d.definitionPath),
        );
        expect(virtual.componentDefinitions[0]?.functions.map((m) => m.path)).toContain(
          "public.js",
        );
        expect(modulesOf(virtual)).toEqual(["isolate hits.js"]);
        // A hand-written component in a folder of the app.
        expect(
          yield* refused({
            modules: { hits: HitsModule },
            components: [Convex.Component("local", { from: "./local/convex.config" })],
          }),
        ).toContain(
          "For a component of the app, pass `modules` and `schema` to `Convex.Component`.",
        );
      }),
    local,
  );

  it.effect(
    "a local component occupies its own deployment slot in the virtual build and CLI fixture",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const spec = yield* specOf({
          modules: { audited: AuditedModule },
          components: [Audit],
        });
        expect(spec.components).toEqual([
          {
            name: "audit",
            modules: [
              {
                module: "log",
                main: (yield* Path.Path).join(MODULES_DIR, "src", "audit/log.live.ts"),
                name: "LogModule",
                node: false,
                functions: [
                  { path: "log:append", kind: "mutation" },
                  { path: "log:caller", kind: "query" },
                  { path: "log:latest", kind: "query" },
                  { path: "log:mark", kind: "mutation" },
                  { path: "log:variable", kind: "query" },
                ],
              },
            ],
            schema: { tables: ["entries"], exported: expect.stringContaining('"entries"') },
          },
        ]);
        // Nothing of it needs Convex's bundler.

        const input = { spec, rootDir: MODULES_DIR, name: "request-local-component" };
        const appDir = yield* writeGeneratedApp(input);
        const written = (file: string) => fs.readFileString(`${appDir}/${file}`);
        expect(yield* written("convex/convex.config.ts")).toBe(
          [
            `import { defineApp } from "convex/server";`,
            `import component0 from "../components/audit/convex.config";`,
            ``,
            `const app = defineApp();`,
            `app.use(component0, { name: "audit" });`,
            ``,
            `export default app;`,
            ``,
          ].join("\n"),
        );
        expect(yield* written("components/audit/convex.config.ts")).toBe(
          [
            `import { defineComponent } from "convex/server";`,
            ``,
            `export default defineComponent("audit");`,
            ``,
          ].join("\n"),
        );
        expect(yield* written("components/audit/log.ts")).toBe(
          [
            `import { LogModule } from "../../../../../../src/audit/log.live.ts";`,
            ``,
            `export const append = LogModule.serve("append");`,
            `export const caller = LogModule.serve("caller");`,
            `export const latest = LogModule.serve("latest");`,
            `export const mark = LogModule.serve("mark");`,
            `export const variable = LogModule.serve("variable");`,
            ``,
          ].join("\n"),
        );
        expect((yield* fs.readDirectory(`${appDir}/components/audit`)).toSorted()).toEqual([
          "convex.config.ts",
          "log.ts",
          "schema.ts",
        ]);

        /** The component slots of a request, without the shared chunks. */
        const slotsOf = (request: PushRequest) => ({
          dependencies: request.appDefinition.dependencies,
          components: request.componentDefinitions.map((definition) => ({
            path: definition.definitionPath,
            definition: definition.definition.path,
            dependencies: definition.dependencies,
            schema: definition.schema?.path ?? null,
            functions: definition.functions
              .map((module) => `${module.environment} ${module.path}`)
              .filter((module) => !module.includes(" _deps/")),
          })),
        });
        const requests = {
          folder: yield* folderPushRequest(input),
          rolldown: yield* rolldownPushRequest(input),
        };
        for (const request of Object.values(requests)) {
          expect(slotsOf(request)).toEqual({
            dependencies: ["../components/audit"],
            components: [
              {
                path: "../components/audit",
                definition: "convex.config.js",
                dependencies: [],
                schema: "schema.js",
                functions: ["isolate log.js"],
              },
            ],
          });
          expect(modulesOf(request)).toEqual(["isolate audited.js"]);
          // The app imports the definition from the address that the server gives the component.
          expect(request.appDefinition.definition.source).toContain(
            `./_componentDeps/${Buffer.from("../components/audit").toString("base64url")}`,
          );
          // The component names itself, and its schema is the exported text.
          const [component] = request.componentDefinitions;
          expect(component?.definition.source).toContain("audit");
          expect(component?.schema?.source).toContain("entries");
          // The code of the component's functions is in the component, by its own file.
          expect(component?.functions.map((module) => module.source).join("\n")).toContain(
            "LogModule",
          );
        }
        // `convex deploy` finds the component in the generated folder, and builds the same request.
        const asTheCli = yield* buildPushRequest({ appDir });
        expect(textOf(asTheCli) === (yield* requestFromCli(appDir))).toBe(true);

        // A job of a component is a module of the component.
        const withJob = yield* specOf({
          modules: { audited: AuditedModule },
          components: [AuditWithJob],
        });
        for (const build of BUILDERS) {
          const request = yield* build({
            spec: withJob,
            rootDir: MODULES_DIR,
            name: "request-local-component-job",
          });
          expect(slotsOf(request).components[0]?.functions).toEqual([
            "isolate crons.js",
            "isolate log.js",
          ]);
        }

        const refused = (app: App) => refusal(specOf(app));
        expect(
          yield* refused({
            components: [Convex.Component("names", { modules: { names: NamesModule } })],
          }),
        ).toContain(
          'the module "names" of the component "names" runs in Node.js, and Convex runs no Node.js code in a component.',
        );
        expect(
          yield* refused({
            components: [Convex.Component("audit-log", { modules: { log: LogModule } })],
          }),
        ).toContain('"audit-log" cannot be the name of a component: use letters, digits and _.');
        expect(
          yield* refused({ components: [Convex.Component("empty", { modules: {} })] }),
        ).toContain('The component "empty" has no module.');
        // The Layer of a module of the component implements less than the module lists.
        expect(
          yield* refusal(specOf({ components: [Audit] }, (module) => listed(module).slice(1))),
        ).toContain(
          'The module "log" of the component "audit" lists functions that its Layer does not implement: log:append.',
        );
      }),
    local,
  );

  it.effect(
    "builds virtual entries without materializing a Convex project",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const rootDir = yield* fs.makeTempDirectoryScoped({
          directory: MODULES_DIR,
          prefix: "virtual-",
        });
        const spec = yield* specOf(APP);
        const request = yield* deployRequest({ appDir: rootDir, spec });
        expect(sourceOf(request, "messages.js").length).toBeGreaterThan(0);
        expect(yield* fs.readDirectory(rootDir)).toEqual([]);
      }),
    local,
  );
});
