// Push requests built directly from served functions. No backend is called here.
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
import { FunctionSource } from "@alchemy.run/convex/Serve";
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
import { logFunctions } from "./fixtures/effect-modules/src/audit/log.live.ts";
import { Append, Mark } from "./fixtures/effect-modules/src/audit/log.ts";
import { auditFunctions, Recent } from "./fixtures/effect-modules/src/audited.ts";
import { AppCrons } from "./fixtures/effect-modules/src/crons.ts";
import { digest } from "./fixtures/effect-modules/src/digest.ts";
import { Counter, hitFunctions, SecondCounter } from "./fixtures/effect-modules/src/hits.ts";
import { AppHttp } from "./fixtures/effect-modules/src/http.ts";
import { whoami } from "./fixtures/effect-modules/src/identity.ts";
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
  anotherList,
  badPath,
  nodeAction,
  nodeQuery,
  nestedSchema,
  reserved,
  selected,
} from "./fixtures/effect-modules/src/invalid.ts";
import {
  MessagesLive,
  add,
  list,
  messageFunctions,
} from "./fixtures/effect-modules/src/messages.live.ts";
import { AddMessage, Messages } from "./fixtures/effect-modules/src/messages.ts";
import { camelCase } from "./fixtures/effect-modules/src/names.ts";
import { countMessages } from "./fixtures/effect-modules/src/stats.ts";
import { ping } from "./fixtures/effect-modules/src/variants/barrel.ts";
import { HttpInNodeFile, nodeSide } from "./fixtures/effect-modules/src/variants/node-http.ts";
import { annotated } from "./fixtures/effect-modules/src/variants/stack-annotated.ts";
import { stacked } from "./fixtures/effect-modules/src/variants/stack.ts";
import { twoDefault, twoNode } from "./fixtures/effect-modules/src/variants/two.ts";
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

/** Arguments before the check that each served function belongs to its Layer. */
type App = Omit<AppInput, "functions" | "components"> & {
  readonly functions?: ReadonlyArray<Convex.ServedFunction>;
  readonly components?: ReadonlyArray<Convex.AnyComponent>;
};

const listed = (served: Convex.ServedFunction) => [served[FunctionSource].fn.path];

/** The whole fixture app: three modules of functions, the table, the jobs and the routes. */
const APP: App = {
  functions: [...messageFunctions, digest, countMessages],
  schema: [Messages],
  crons: AppCrons,
  http: AppHttp,
};

/** Model the paths provided by each Layer without running its constructors. */
const specOf = (
  app: App,
  implemented: (served: Convex.ServedFunction) => ReadonlyArray<string> = listed,
) => {
  const input = (served: Convex.ServedFunction) => ({ served, implemented: implemented(served) });
  return describeModules({
    ...app,
    functions: (app.functions ?? []).map(input),
    components: app.components?.map((component): ComponentInput =>
      "functions" in component
        ? {
            component,
            part: {
              functions: component.functions.map(input),
              schema: component.schema,
              crons: component.crons,
            },
          }
        : { component },
    ),
  });
};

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
 * What the types of `Convex.Functions` and `Convex.serve` refuse. It is
 * never run: the check is that each marked line is an error.
 */
export const refusedByTheTypes = (): ReadonlyArray<unknown> => [
  Convex.Functions("FolderEffect", Effect.succeed({ backend, rootDir: "." })),
  // @ts-expect-error the provider's serialized app is not a declaration
  Convex.Functions("Raw", { backend, rootDir: ".", app: { modules: [] } }),
  // @ts-expect-error a conventional project needs its directory
  Convex.Functions("NoSource", { backend }),
  // @ts-expect-error a folder uses its own schema
  Convex.Functions("Mixed", { backend, rootDir: ".", functions: MessagesLive, schema: [Messages] }),
  // @ts-expect-error folder bundling options belong in convex.json
  Convex.Functions("NoApp", { backend, rootDir: ".", bundler: {} }),
  // A module under its own name, and a name with a folder.
  Convex.Functions("Valid", {
    backend,
    functions: [...messageFunctions, countMessages],
    schema: [Messages],
    crons: AppCrons,
    http: AppHttp,
  }),
  Convex.Functions("RoutesOnly", { backend, http: AppHttp }),
  Convex.Functions("MissingHttpSource", {
    backend,
    // @ts-expect-error a folder export has no source file for a direct push
    http: Convex.http(Layer.empty),
  }),
  Convex.Functions("HttpInFunctions", {
    backend,
    // @ts-expect-error HTTP routes are separate from served functions
    functions: [AppHttp],
  }),
  Convex.Functions("DeclarationInFunctions", {
    backend,
    // @ts-expect-error the declaration alone does not supply the implementation
    functions: [AddMessage],
  }),
  Convex.Functions("MissingSource", {
    backend,
    // @ts-expect-error ordinary folder exports have no entry point for a direct push
    functions: [Convex.serve(AddMessage, MessagesLive)],
  }),
  Convex.Functions("FunctionAsHttp", {
    backend,
    // @ts-expect-error HTTP routes require a router
    http: add,
  }),
  Convex.Functions("TwoHttp", {
    backend,
    // @ts-expect-error HTTP takes one router
    http: [AppHttp, AppHttp],
  }),
  Convex.Functions("TableInFunctions", {
    backend,
    // @ts-expect-error a table is not a served function
    functions: [Messages],
  }),
  Convex.Functions("JobForNoModule", {
    backend,
    functions: messageFunctions,
    crons: [
      Convex.cronJob("tick", Duration.minutes(1), AddMessage, { channel: "cron", body: "tick" }),
      // @ts-expect-error `functions` does not include "ghost:run"
      Convex.cronJob("haunt", Duration.minutes(1), Ghost),
    ],
  }),
  Convex.Functions("JobWithoutModules", {
    backend,
    crons: [
      // @ts-expect-error no function list supplies "messages:add"
      Convex.cronJob("tick", Duration.minutes(1), AddMessage, { channel: "cron", body: "tick" }),
    ],
  }),
  // Two mounts of the same package, with or without its API type.
  Convex.Functions("ValidComponents", {
    backend,
    functions: hitFunctions,
    components: [Counter, SecondCounter] as const,
  }),
  Convex.Functions("InvalidComponent", {
    backend,
    // @ts-expect-error a function cannot be mounted as a component
    components: [add],
  }),
  // The functions of a component have the types of its package.
  Convex.callMutation(Counter.api.public.add, { name: "hits", count: 1 }),
  // @ts-expect-error `count` is a number
  Convex.callMutation(Counter.api.public.add, { name: "hits", count: "1" }),
  // @ts-expect-error `count` of the component is a query
  Convex.callMutation(Counter.api.public.count, { name: "hits" }),
  // @ts-expect-error the component has no such function
  Counter.api.public.nothing,
  // @ts-expect-error an npm mount without an API type has no callable references
  Convex.callMutation(SecondCounter.api.public.add, { anything: true }),
  // A component that the app defines, next to one from a package.
  Convex.Functions("ValidLocalComponent", {
    backend,
    functions: auditFunctions,
    components: [Audit, Counter],
  }),
  Convex.Functions("InvalidJob", {
    backend,
    functions: messageFunctions,
    // @ts-expect-error a declaration has no schedule or job name
    crons: [AddMessage],
  }),
  // The app calls a function of such a component by its declaration.
  Audit.run(Append, { action: "messages:add", detail: "hello" }),
  // @ts-expect-error `detail` is a text
  Audit.run(Append, { action: "messages:add", detail: 1 }),
  // @ts-expect-error the app cannot call an internal function of a component
  Audit.run(Mark, { detail: "hello" }),
  // @ts-expect-error the component does not include "messages:add"
  Audit.run(AddMessage, { channel: "general", body: "hello" }),
  Layer.succeed(
    Recent,
    // @ts-expect-error a query cannot run a mutation of the component
    Effect.fn(function* () {
      yield* Audit.run(Append, { action: "messages:add", detail: "hello" });
      return [];
    }),
  ),
  Layer.succeed(
    Recent,
    // @ts-expect-error a query cannot mutate an npm component either
    Effect.fn(function* () {
      yield* Convex.callMutation(Counter.api.public.add, { name: "hits", count: 1 });
      return [];
    }),
  ),
  Convex.Component("wrongFunction", {
    // @ts-expect-error the declaration has no implementation
    functions: [Append],
  }),
  Convex.Component("wrongJob", {
    functions: logFunctions,
    crons: [
      // @ts-expect-error the component does not include "messages:add"
      Convex.cronJob("tick", Duration.minutes(1), AddMessage, { channel: "cron", body: "tick" }),
    ],
  }),
  Convex.Functions("AuthWithoutIssuer", {
    backend,
    functions: [whoami],
    auth: {
      providers: [
        // @ts-expect-error a custom JWT provider names its issuer
        { type: "customJwt", jwks: "data:text/plain,{}", algorithm: "RS256" },
      ],
    },
  }),
  Convex.Functions("AuthWithAnotherAlgorithm", {
    backend,
    functions: [whoami],
    auth: {
      providers: [
        {
          type: "customJwt",
          issuer: "https://issuer.example",
          jwks: "https://issuer.example/keys",
          // @ts-expect-error Convex takes RS256 and ES256
          algorithm: "HS256",
        },
      ],
    },
  }),
  // @ts-expect-error this Layer does not provide CountMessages
  Convex.serve(CountMessages, MessagesLive, { main: import.meta.url }),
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

layer(PlatformServices)("convex push request from served functions", (it) => {
  it.effect(
    "a folder and a direct push both export a native Convex HTTP router",
    () =>
      Effect.sync(() => {
        for (const router of [Convex.http(Layer.empty), AppHttp]) {
          expect(router.lookup("/channels/general/messages", "GET")?.slice(1)).toEqual([
            "GET",
            "/*",
          ]);
        }
      }),
    local,
  );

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
        expect(
          spec.modules.map((m) => [m.module, m.functions.map((fn) => fn.name), m.node]),
        ).toEqual([
          ["digest", ["digest"], true],
          ["messages", ["add", "list"], false],
          ["stats/channels", ["countMessages"], false],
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
            `export { add } from "../../../../../src/messages.live.ts";`,
            `export { list } from "../../../../../src/messages.live.ts";`,
            ``,
          ].join("\n"),
        );
        expect(yield* text("digest.ts")).toBe(
          [
            `"use node";`,
            ``,
            `export { digest as sha256 } from "../../../../../src/digest.ts";`,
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
          `export { AppHttp as default } from "../../../../../src/http.ts";\n`,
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
          expect(sourceOf(request, "crons.js")).not.toContain("messages:list");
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
          spec: yield* specOf({ functions: [ping] }),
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
          spec: yield* specOf({ functions: [stacked] }),
          rootDir: MODULES_DIR,
          name: "request-stack",
        };
        for (const pure of [[], ["convex-effect-modules-fixture"]]) {
          const error = yield* rolldownPushRequest({ ...input, pure }).pipe(Effect.flip);
          expect(error._tag).toBe("BundleFailed");
          expect(error.message).toContain("unresolved import");
        }
        // With `/* @__PURE__ */` on the stack and on each call in its arguments.
        const annotatedRequest = yield* rolldownPushRequest({
          spec: yield* specOf({ functions: [annotated] }),
          rootDir: MODULES_DIR,
          name: "request-stack-annotated",
        });
        expect(importsOf(annotatedRequest, "isolate")).toEqual([]);
        expect(sourceOf(annotatedRequest, "annotated.js")).not.toContain("providers()");
      }),
    local,
  );

  it.effect(
    "a Node.js module and a default-runtime module in one file are refused",
    () =>
      Effect.gen(function* () {
        const error = yield* specOf({
          functions: [twoDefault, twoNode],
        }).pipe(Effect.flip);
        expect(error.message).toContain(
          'holds function "two_default:echo" and function "two_node:hash", and only one of them runs in Node.js',
        );
        // Code from the same file can remain in the bundle of the other module.
        const spec: AppSpec = {
          modules: [
            {
              module: "two_default",
              node: false,
              functions: [
                {
                  path: "two_default:echo",
                  kind: "query",
                  main: (yield* Path.Path).join(MODULES_DIR, "src", "variants/two.ts"),
                  name: "twoDefault",
                },
              ],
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
    "groups functions by declared path across files and exposes only the selected implementation",
    () =>
      Effect.gen(function* () {
        const spec = yield* specOf({ functions: [anotherList, add] });
        expect(spec.modules).toHaveLength(1);
        expect(spec.modules[0]?.functions.map(({ path, name }) => [path, name])).toEqual([
          ["messages:add", "add"],
          ["messages:list", "anotherList"],
        ]);
        expect(yield* specOf({ functions: [add, anotherList] })).toEqual(spec);
        const selected = yield* specOf({ functions: [anotherList] }, () => [
          "messages:add",
          "messages:list",
        ]);
        expect(selected.modules[0]?.functions.map((fn) => fn.path)).toEqual(["messages:list"]);
        const built = yield* rolldownPushRequest({ spec, rootDir: MODULES_DIR, name: "split" });
        expect(modulesOf(built)).toEqual(["isolate messages.js"]);
      }),
    local,
  );

  it.effect(
    "never substitutes an exported function with the same path for the selected function",
    () =>
      Effect.gen(function* () {
        expect(yield* refusal(specOf({ functions: selected }))).toContain(
          'must export the selected function "messages:list"',
        );
      }),
    local,
  );

  it.effect(
    "never substitutes a router from the same file for the selected router",
    () =>
      Effect.gen(function* () {
        const http = Convex.http(Layer.empty, { main: AppHttp.main });
        expect(yield* refusal(specOf({ http }))).toContain("must export the selected HTTP router");
      }),
    local,
  );

  it.effect(
    "rejects duplicate or invalid paths, missing implementations and incompatible runtimes",
    () =>
      Effect.gen(function* () {
        const refused = (functions: ReadonlyArray<Convex.ServedFunction>) =>
          refusal(specOf({ functions }));
        expect(yield* refused([list, anotherList])).toContain('Duplicate function "messages:list"');
        expect(yield* refused([reserved])).toContain(
          '"crons" cannot be the name of a Convex module',
        );
        expect(yield* refused([nestedSchema])).toContain(
          '"notes/schema" cannot be the name of a Convex module',
        );
        expect(yield* refused([badPath])).toContain('Invalid function path "messages:not-valid"');
        expect(yield* refusal(specOf({ functions: [list] }, () => ["messages:add"]))).toContain(
          'The Layer for "messages:list" does not implement that function.',
        );
        expect(yield* refused([nodeQuery])).toContain("Convex runs only actions in Node.js");
        expect(yield* refused([add, nodeAction])).toContain("must use the same runtime");
        expect(yield* refused([])).toContain("`functions` is empty");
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
        const messages = messageFunctions;

        expect(yield* refused({ schema: [Messages, Messages] })).toContain(
          'InvalidConvexProject: `schema` lists two tables with the name "messages".',
        );
        // The routes run in the default runtime.
        expect(yield* refused({ functions: [nodeSide], http: HttpInNodeFile })).toContain(
          'holds function "node_side:hash" and HTTP router, and only one of them runs in Node.js',
        );

        // A job for a function that no module of the push serves.
        expect(yield* refused({ functions: messages, crons: UnknownFunction })).toContain(
          'The cron job "haunt" runs "ghost:run", which is missing from `functions`.',
        );
        // The job targets a function absent from the list.
        expect(yield* refused({ crons: AppCrons })).toContain(
          'The cron job "tick" runs "messages:add", which is missing from `functions`.',
        );
        expect(yield* refused({ functions: messages, crons: QueryJob })).toContain(
          'The cron job "read" runs "messages:list", which is a query.',
        );
        // What does not map onto the schedules of Convex.
        expect(yield* refused({ functions: messages, crons: HalfSecond })).toContain(
          'The cron job "fast" has an interval of',
        );
        expect(yield* refused({ functions: messages, crons: WithZone })).toContain(
          'The cron job "local" has a time zone.',
        );
        expect(yield* refused({ functions: messages, crons: WithSeconds })).toContain(
          'The cron job "precise" has a seconds field.',
        );
        expect(yield* refused({ functions: messages, crons: BothDays })).toContain(
          'The cron job "both" limits both the day of the month and the day of the week.',
        );
        // Convex refuses a name with a character outside ASCII.
        const badName = yield* refused({ functions: messages, crons: BadName });
        expect(badName).toContain("`crons` cannot be made:");
        // The schema of the function refuses the arguments.
        const wrongArgs = yield* refused({ functions: messages, crons: WrongArgs });
        expect(wrongArgs).toContain("`crons` cannot be made:");
      }),
    local,
  );

  it.effect(
    "the auth config uses the resolved Convex providers in a single module",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const auth: Convex.AuthConfig = {
          providers: [
            {
              type: "customJwt",
              issuer: "https://issuer.example",
              jwks: "https://issuer.example/keys",
              algorithm: "RS256",
              applicationID: "app",
            },
            { domain: "https://accounts.example", applicationID: "convex" },
          ],
        };
        // `Convex.Functions` adds the config to the spec, where its outputs are resolved.
        const specWith = (config: Convex.AuthConfig) =>
          specOf({ functions: [whoami], auth: config }).pipe(
            Effect.map((spec): AppSpec => ({ ...spec, auth: config })),
          );
        const input = { spec: yield* specWith(auth), rootDir: MODULES_DIR, name: "request-auth" };
        const appDir = yield* writeGeneratedApp(input);
        expect(yield* fs.readFileString(`${appDir}/convex/auth.config.ts`)).toBe(
          `export default ${JSON.stringify(auth)};\n`,
        );
        const folder = yield* folderPushRequest(input);
        const rolldown = yield* rolldownPushRequest({ ...input, name: "request-auth-rolldown" });
        for (const request of [folder, rolldown]) {
          expect(modulesOf(request)).toEqual(["isolate auth.config.js", "isolate identity.js"]);
          // As Convex's bundler: the auth config is the last module.
          expect(request.appDefinition.changedModules.at(-1)?.path).toBe("auth.config.js");
          const source = sourceOf(request, "auth.config.js");
          expect(source).toContain("https://issuer.example/keys");
          expect(source).toContain("https://issuer.example");
          expect(source).not.toContain("import");
        }
        // `convex deploy` builds the same request from the generated folder.
        const asTheCli = yield* buildPushRequest({ appDir });
        expect(textOf(asTheCli) === (yield* requestFromCli(appDir))).toBe(true);

        const notText: Convex.AuthConfig = JSON.parse(
          `{"providers":[{"domain":"https://issuer.example","applicationID":7}]}`,
        );
        for (const build of BUILDERS) {
          const refused = (config: Convex.AuthConfig) =>
            refusal(specWith(config).pipe(Effect.flatMap((spec) => build({ ...input, spec }))));
          expect(yield* refused(notText)).toContain(
            "Expected a string for auth.providers[0].applicationID.",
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
        const names = [camelCase];
        const input = (app: App, name: string) =>
          specOf(app).pipe(Effect.map((spec) => ({ spec, rootDir: MODULES_DIR, name })));

        // The Node.js version and the source text in the maps: both builders.
        const versioned = yield* input(
          {
            functions: [...names, ...messageFunctions],
            node: { nodeVersion: "22" },
            bundler: { includeSourcesContent: true },
          },
          "request-options",
        );
        const plain = yield* input({ functions: messageFunctions }, "request-plain");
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
          { functions: names, node: { defaultMemoryMb: 1024 } },
          "request-memory",
        );
        for (const build of BUILDERS) {
          expect(yield* refusal(build(memory))).toContain(
            "InvalidConvexProject: `node.defaultMemoryMb` needs convex 1.51.0 or later, and the app has convex 1.49.0.",
          );
        }
        expect(
          yield* specOf({ functions: names, node: { defaultMemoryMb: 0.5 } }).pipe(
            Effect.flip,
            Effect.map((error) => error.message),
          ),
        ).toBe("`node.defaultMemoryMb` must be an integer.");

        // A package that the bundle leaves out: both builders resolve the imported dependency.
        const external = yield* input(
          { functions: names, node: { externalPackages: ["camelcase"] } },
          "request-external",
        );
        const left = yield* folderPushRequest(external);
        expect(left.nodeDependencies).toEqual([{ name: "camelcase", version: "10.0.0" }]);
        expect(importsOf(left, "node")).toEqual(["camelcase"]);
        // Without the option the code of the package is in the bundle.
        const inside = yield* folderPushRequest(
          yield* input({ functions: names }, "request-inside"),
        );
        expect(inside.nodeDependencies).toEqual([]);
        expect(importsOf(inside, "node")).toEqual([]);
        const virtual = yield* rolldownPushRequest(external);
        expect(virtual.nodeDependencies).toEqual(left.nodeDependencies);
        expect(importsOf(virtual, "node")).toEqual(["camelcase"]);
        // A package that the app does not depend on cannot be installed by Convex.
        const stranger = yield* input(
          { functions: names, node: { externalPackages: ["left-pad"] } },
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
        const functions = messageFunctions;
        const components = [AuditWithJob, Counter, SecondCounter] as const;
        const mark = Convex.cronJob("mark", Duration.hours(1), AddMessage, {
          channel: "general",
          body: "mark",
        });
        // The app and the component may both have a job called "mark".
        const crons = [...AppCrons, mark] as const;
        const spec = yield* specOf({ functions, components, crons });
        expect(spec.components?.map((c) => c.name)).toEqual([
          "auditWithJob",
          "secondCounter",
          "shardedCounter",
        ]);
        expect(spec.crons?.jobs.map((job) => job.name)).toEqual(["mark", "tick", "weekly"]);
        expect(
          yield* specOf({
            functions,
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
        const functions = messageFunctions;
        const sameName = Convex.Component("audit", { from: Counter.from });
        expect(yield* refusal(specOf({ components: [Audit, sameName] }))).toContain(
          'Two components have the mount name "audit"',
        );
        expect(yield* refusal(specOf({ functions, crons: [...AppCrons, ...AppCrons] }))).toContain(
          "Cron identifier registered twice: tick",
        );
        const job = Convex.cronJob("mark", Duration.seconds(1), Mark, { detail: "job" });
        const audit = Convex.Component("audit", { functions: logFunctions, crons: [job, job] });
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
          functions: hitFunctions,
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
            functions: hitFunctions,
            components: [Convex.Component("local", { from: "./local/convex.config" })],
          }),
        ).toContain(
          "For a component of the app, pass `functions` and `schema` to `Convex.Component`.",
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
          functions: auditFunctions,
          components: [Audit],
        });
        const logFile = (yield* Path.Path).join(MODULES_DIR, "src", "audit/log.live.ts");
        expect(spec.components).toEqual([
          {
            name: "audit",
            modules: [
              {
                module: "log",
                node: false,
                functions: ["append", "caller", "latest", "mark", "variable"].map((name) => ({
                  main: logFile,
                  name,
                  path: "log:" + name,
                  kind: name === "append" || name === "mark" ? "mutation" : "query",
                })),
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
            ...["append", "caller", "latest", "mark", "variable"].map(
              (name) => `export { ${name} } from "../../../../../../src/audit/log.live.ts";`,
            ),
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
            "log:append",
          );
        }
        // `convex deploy` finds the component in the generated folder, and builds the same request.
        const asTheCli = yield* buildPushRequest({ appDir });
        expect(textOf(asTheCli) === (yield* requestFromCli(appDir))).toBe(true);

        // A job of a component is a module of the component.
        const withJob = yield* specOf({
          functions: auditFunctions,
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
            components: [Convex.Component("names", { functions: [camelCase] })],
          }),
        ).toContain(
          'the module "names" of the component "names" runs in Node.js, and Convex runs no Node.js code in a component.',
        );
        expect(
          yield* refused({
            components: [Convex.Component("audit-log", { functions: logFunctions })],
          }),
        ).toContain('"audit-log" cannot be the name of a component: use letters, digits and _.');
        expect(
          yield* refused({ components: [Convex.Component("empty", { functions: [] })] }),
        ).toContain('The component "empty" has no functions.');
        // The component also checks the Layer of each served function.
        expect(
          yield* refusal(specOf({ components: [Audit] }, (module) => listed(module).slice(1))),
        ).toContain(
          'The Layer for "log:append" of the component "audit" does not implement that function.',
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
