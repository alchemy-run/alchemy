// Push requests built directly from served functions. No backend is called here.
import * as Convex from "@alchemy.run/convex";
import {
  buildPushRequest,
  type PushRequest,
} from "@alchemy.run/convex/internal/bundle/pushRequest";
import {
  type AppInput,
  type AppSpec,
  describeModules,
} from "@alchemy.run/convex/internal/layers/modules";
import { expect, layer } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Output from "alchemy/Output";
import { PlatformServices } from "alchemy/Util/PlatformServices";
import { httpActionGeneric } from "convex/server";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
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
  OtherAdd,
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

const local = { tags: ["provider:convex", "local"], timeout: 120_000 };

const MODULES_DIR = `${import.meta.dirname}/fixtures/effect-modules`;

/** The shared chunks of a request: code that two modules of one runtime import. */
const chunksOf = (request: PushRequest) =>
  request.appDefinition.changedModules
    .map((module) => module.path)
    .filter((path) => path.startsWith("_deps/"));

type App = Partial<AppInput>;

/** The whole fixture app: three modules of functions, the table, the jobs and the routes. */
const APP: App = {
  functions: [...messageFunctions, digest, countMessages],
  schema: [Messages],
  crons: AppCrons,
  http: AppHttp,
};

const specOf = (app: App) => describeModules({ functions: [], ...app });

const backend = { url: "http://127.0.0.1:3210", adminKey: Redacted.make("not-a-key") };

const { test } = Test.make({ providers: Convex.providers() });

test.provider(
  "planning resolves target, folder, schema flag and auth Effects without losing Outputs",
  (stack) =>
    Effect.gen(function* () {
      const provider = { domain: "https://example.org", applicationID: "convex" };
      const auth = { providers: [provider] };
      const deployment = { deploymentName: "example", url: "https://example.convex.cloud" };
      const flags = {
        allowUnstagingSchema: Effect.succeed(false),
        skipLargeIndexesCheck: Effect.succeed(false),
      };
      const plan = yield* stack.plan(
        Effect.gen(function* () {
          yield* Convex.Functions("Folder", {
            deployment: Effect.succeed(deployment),
            rootDir: Effect.succeed("."),
            memo: { include: [Effect.succeed("src/**")] },
            ...flags,
          });
          yield* Convex.Functions("Whole", {
            backend: Effect.succeed(backend),
            auth: Effect.succeed(auth),
            ...flags,
          });
          yield* Convex.Functions("Nested", {
            backend: {
              url: Effect.succeed(backend.url),
              adminKey: Output.literal(backend.adminKey),
            },
            auth: {
              providers: [
                {
                  domain: Effect.succeed(provider.domain),
                  applicationID: Output.literal(provider.applicationID),
                },
              ],
            },
          });
        }),
      );
      const resolved = { allowUnstagingSchema: false, skipLargeIndexesCheck: false };
      expect(plan.resources).toMatchObject({
        Folder: { props: { ...resolved, deployment, rootDir: ".", memo: { include: ["src/**"] } } },
        Whole: { props: { ...resolved, backend, app: { auth } } },
        Nested: { props: { backend, app: { auth } } },
      });
    }),
  local,
);

type Refusal = { readonly _tag: string; readonly message: string };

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
  Convex.Functions("OnlySchema", { backend, schema: [Messages] }),
  Convex.Functions("OnlyComponent", { backend, components: [Counter] }),
  Convex.Functions("DeclaredEffect", Effect.succeed({ backend, functions: messageFunctions })),
  // @ts-expect-error choose a folder or a list
  Convex.Functions("Both", { backend, rootDir: ".", functions: messageFunctions }),
  Convex.Functions(
    "BothEffect",
    // @ts-expect-error an Effect cannot supply a folder and a list either
    Effect.succeed({ backend, rootDir: ".", functions: messageFunctions }),
  ),
  // @ts-expect-error file patterns only make sense for a folder
  Convex.Functions("Patterns", {
    backend,
    functions: messageFunctions,
    memo: { include: ["src/**"] },
  }),
  // @ts-expect-error npm components identify their own source
  Convex.Component("counter", { from: Counter.from }),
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
    .toSorted();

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
        // A route that a library adds to the router of Effect routes keeps its own handler.
        const router = Convex.http(Layer.empty);
        const callback = httpActionGeneric(async () => new Response("theirs"));
        router.route({ path: "/callback", method: "GET", handler: callback });
        expect(router.lookup("/callback", "GET")?.[0]).toBe(callback);
        expect(router.lookup("/elsewhere", "GET")?.[0]).not.toBe(callback);
      }),
    local,
  );

  it.effect(
    "modules of two runtimes get a bundle of their own file, and the schema and the jobs are written from data",
    () =>
      Effect.gen(function* () {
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
              schedule: { type: "cron", cron: "0 9 * * 1" },
            },
          ],
        });
        expect(spec.http).toEqual({
          main: (yield* Path.Path).join(MODULES_DIR, "src", "http.ts"),
          name: "AppHttp",
        });
        const request = yield* buildPushRequest({ spec });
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
      }),
    local,
  );

  it.effect(
    "isolate modules cannot import deployment code, even through a re-export or a pure annotation",
    () =>
      Effect.gen(function* () {
        for (const fn of [ping, stacked, annotated]) {
          const error = yield* buildPushRequest({
            spec: yield* specOf({ functions: [fn] }),
          }).pipe(Effect.flip);
          expect(error._tag).toBe("BundleError");
          expect(error.message).toContain('Could not resolve "node:');
        }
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
        const input = { spec };
        const bundleError = yield* buildPushRequest(input).pipe(Effect.flip);
        expect(bundleError.message).toContain('Could not resolve "node:crypto"');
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
        const selected = yield* specOf({ functions: [anotherList] });
        expect(selected.modules[0]?.functions.map((fn) => fn.path)).toEqual(["messages:list"]);
        const built = yield* buildPushRequest({ spec });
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
    "rejects duplicate or invalid paths and incompatible runtimes",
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
        expect(yield* refused([nodeQuery])).toContain("Convex runs only actions in Node.js");
        expect(yield* refused([add, nodeAction])).toContain("must use the same runtime");
        expect(yield* refused([])).toContain("`functions` is empty");
        for (const empty of [{ components: [] }, { schema: [] }, { crons: [] }]) {
          expect(yield* refusal(specOf({ functions: [], ...empty }))).toContain(
            "`functions` is empty",
          );
        }
      }),
    local,
  );

  it.effect(
    "a shared Layer keeps independent declarations with the same path separate",
    () =>
      Effect.gen(function* () {
        const spec = { args: Schema.Struct({}), returns: Schema.String };
        class App extends Convex.Query<App>()("items:list", spec) {}
        class Part extends Convex.Query<Part>()("items:list", { ...spec, internal: true }) {}
        const appHandler = () => Effect.succeed("app");
        const partHandler = () => Effect.succeed("component");
        const app = Layer.succeed(App, appHandler);
        const part = Layer.succeed(Part, partHandler);
        for (const layer of [Layer.mergeAll(app, part), Layer.mergeAll(part, app)]) {
          const context = yield* Layer.build(layer);
          expect(Context.get(context, App)).toBe(appHandler);
          expect(Context.get(context, Part)).toBe(partHandler);
        }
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
        const wrongTarget = Convex.cronJob("wrong", Duration.hours(1), OtherAdd);
        expect(yield* refused({ functions: messages, crons: [wrongTarget] })).toContain(
          'The cron job "wrong" refers to a different declaration of "messages:add"',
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
        const input = { spec: yield* specWith(auth) };
        const request = yield* buildPushRequest(input);
        expect(modulesOf(request)).toEqual(["isolate auth.config.js", "isolate identity.js"]);
        // As Convex's bundler: the auth config is the last module.
        expect(request.appDefinition.changedModules.at(-1)?.path).toBe("auth.config.js");
        const source = sourceOf(request, "auth.config.js");
        expect(source).toContain("https://issuer.example/keys");
        expect(source).toContain("https://issuer.example");
        expect(source).not.toContain("import");

        const notText: Convex.AuthConfig = JSON.parse(
          `{"providers":[{"domain":"https://issuer.example","applicationID":7}]}`,
        );
        const refused = (config: Convex.AuthConfig) =>
          refusal(
            specWith(config).pipe(Effect.flatMap((spec) => buildPushRequest({ ...input, spec }))),
          );
        expect(yield* refused(notText)).toContain(
          "Expected a string for auth.providers[0].applicationID.",
        );
      }),
    local,
  );

  it.effect(
    "node and bundler options are respected or rejected explicitly",
    () =>
      Effect.gen(function* () {
        const names = [camelCase];
        const input = (app: App) => specOf(app).pipe(Effect.map((spec) => ({ spec })));

        // The Node.js version and the source text in the maps.
        const versioned = yield* input({
          functions: [...names, ...messageFunctions],
          node: { nodeVersion: "22", defaultMemoryMb: 1024 },
          bundler: { includeSourcesContent: true },
        });
        const plain = yield* input({ functions: messageFunctions });
        const request = yield* buildPushRequest(versioned);
        expect(request.nodeVersion).toBe("22");
        expect(request.nodeDefaultMemoryMb).toBe(1024);
        expect(request.nodeDependencies).toEqual([]);
        const map = (from: PushRequest) =>
          from.appDefinition.changedModules.find((module) => module.path === "messages.js")
            ?.sourceMap ?? "";
        expect(map(request)).toContain('"sourcesContent"');
        const without = yield* buildPushRequest(plain);
        expect(without.nodeVersion).toBe(undefined);
        expect(without.nodeDefaultMemoryMb).toBeUndefined();
        expect(map(without)).not.toContain('"sourcesContent"');

        expect(
          yield* specOf({ functions: names, node: { defaultMemoryMb: 0.5 } }).pipe(
            Effect.flip,
            Effect.map((error) => error.message),
          ),
        ).toBe("`node.defaultMemoryMb` must be an integer.");

        // A package that the bundle leaves out: resolve the imported dependency.
        const external = yield* input({
          functions: names,
          node: { externalPackages: ["camelcase"] },
        });
        const left = yield* buildPushRequest(external);
        expect(left.nodeDependencies).toEqual([{ name: "camelcase", version: "10.0.0" }]);
        expect(importsOf(left, "node")).toEqual(["camelcase"]);
        // Without the option the code of the package is in the bundle.
        const inside = yield* buildPushRequest(yield* input({ functions: names }));
        expect(inside.nodeDependencies).toEqual([]);
        expect(importsOf(inside, "node")).toEqual([]);
        // A package that the app does not depend on cannot be installed by Convex.
        const stranger = yield* input({
          functions: names,
          node: { externalPackages: ["left-pad"] },
        });
        const strangerRefused = yield* refusal(buildPushRequest(stranger));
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
        const sameName = Convex.Component("audit", { from: Counter.from, main: Counter.main });
        expect(yield* refusal(specOf({ components: [Audit, sameName] }))).toContain(
          'Two components have the mount name "audit"',
        );
        const at = (name: string, httpPrefix: string) =>
          Convex.Component(name, { from: Counter.from, main: Counter.main, httpPrefix });
        expect(
          yield* refusal(specOf({ components: [at("first", "/shop"), at("second", "/shop/")] })),
        ).toContain('The components "first" and "second" have the same address');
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
    "the virtual build discovers an npm component",
    () =>
      Effect.gen(function* () {
        const spec = yield* specOf({
          functions: hitFunctions,
          components: [Counter],
        });
        expect(spec.components).toEqual([
          {
            name: "shardedCounter",
            main: (yield* Path.Path).join(MODULES_DIR, "src", "hits.ts"),
            from: "@convex-dev/sharded-counter/convex.config",
          },
        ]);
        const input = { spec };
        const request = yield* buildPushRequest(input);
        expect(modulesOf(request)).toEqual(["isolate hits.js"]);
        expect(request.componentDefinitions.length).toBe(1);
        expect(request.appDefinition.dependencies.length).toBe(1);
        // The module of the app calls the component by reference: it holds no code of it.
        expect(sourceOf(request, "hits.js")).not.toContain("defineComponent");
        const refused = (app: App) => refusal(specOf(app));
        expect(request.appDefinition.dependencies).toEqual(
          request.componentDefinitions.map((d) => d.definitionPath),
        );
        expect(request.componentDefinitions[0]?.functions.map((m) => m.path)).toContain(
          "public.js",
        );
        // A hand-written component in a folder of the app.
        expect(
          yield* refused({
            functions: hitFunctions,
            components: [
              Convex.Component("local", { from: "./local/convex.config", main: import.meta.url }),
            ],
          }),
        ).toContain(
          "For a component of the app, pass `functions` and `schema` to `Convex.Component`.",
        );
      }),
    local,
  );

  it.effect(
    "a local component occupies its own deployment slot in the virtual build",
    () =>
      Effect.gen(function* () {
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

        const input = { spec };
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
        const request = yield* buildPushRequest(input);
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

        // A job of a component is a module of the component.
        const withJob = yield* specOf({
          functions: auditFunctions,
          components: [AuditWithJob],
        });
        const scheduled = yield* buildPushRequest({
          spec: withJob,
        });
        expect(slotsOf(scheduled).components[0]?.functions.toSorted()).toEqual([
          "isolate crons.js",
          "isolate log.js",
        ]);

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
      }),
    local,
  );

  it.effect(
    "a schema or an npm component can stand alone without a function or project directory",
    () =>
      Effect.gen(function* () {
        const schema = yield* buildPushRequest({ spec: yield* specOf({ schema: [Messages] }) });
        expect(schema.appDefinition.schema?.source).toContain("by_channel");
        expect(schema.appDefinition.changedModules).toEqual([]);
        const path = yield* Path.Path;
        const checkout = path
          .relative(path.parse(MODULES_DIR).root, path.resolve(MODULES_DIR, "../../../.."))
          .split(path.sep)
          .join("/");
        expect(schema.appDefinition.definition.sourceMap).not.toContain(checkout + "/");
        const npm = yield* buildPushRequest({
          spec: yield* specOf({ components: [Counter, SecondCounter] }),
        });
        expect(npm.componentDefinitions.length).toBe(1);
        expect(npm.appDefinition.changedModules).toEqual([]);
      }),
    local,
  );
});
