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
import { push as pushSource, ServerPush } from "@alchemy.run/convex/internal/serverPush";
import { serverHttp } from "@alchemy.run/convex/ServerRuntime";
import { expect, layer } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Output from "alchemy/Output";
import { isUserFacing } from "alchemy/UserFacingError";
import { PlatformServices } from "alchemy/Util/PlatformServices";
import { type FunctionReturnType, getFunctionAddress, httpActionGeneric } from "convex/server";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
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
import { AppHttp, Routes } from "./fixtures/effect-modules/src/http.ts";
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
import { HttpInNodeFile, nodeSide } from "./fixtures/effect-modules/src/variants/node-http.ts";
import { twoDefault, twoNode } from "./fixtures/effect-modules/src/variants/two.ts";
import BothUsedLive, { BothUsed } from "./fixtures/runtimes/BothUsed.ts";
import InComponentLive, { InComponent } from "./fixtures/runtimes/InComponent.ts";
import OneFileLive, { OneFile } from "./fixtures/runtimes/OneFile.ts";
import SharedPrefixLive, { SharedPrefix } from "./fixtures/runtimes/SharedPrefix.ts";
import { Archive, CopyLive } from "./fixtures/server/archive.ts";
import { LatestLive } from "./fixtures/server/http.ts";
import HttpOnlyLive, { HttpOnly } from "./fixtures/server/HttpOnly.ts";
import { PublishLive } from "./fixtures/server/publish.ts";
import TwoLayersLive, { OtherLive, TwoLayers } from "./fixtures/server/TwoLayers.ts";
import VaultLive from "./fixtures/server/Vault.ts";

const local = { tags: ["provider:convex", "local"], timeout: 120_000 };

const MODULES_DIR = `${import.meta.dirname}/fixtures/effect-modules`;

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
          yield* Convex.Server.fromDirectory("Folder", {
            rootDir: Effect.succeed("."),
            memo: { include: [Effect.succeed("src/**")] },
            ...flags,
          }).deploy({ deployment: Effect.succeed(deployment) });
          yield* pushSource("Whole", {
            backend: Effect.succeed(backend),
            auth: Effect.succeed(auth),
            ...flags,
          });
          yield* pushSource("Nested", {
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
      expect(plan.resources.Folder?.resource.Type).toBe("Convex.ServerPush");
      expect(ServerPush.Aliases ?? []).toEqual([]);
      const resolved = { allowUnstagingSchema: false, skipLargeIndexesCheck: false };
      expect(plan.resources).toMatchObject({
        Folder: { props: { ...resolved, deployment, rootDir: ".", memo: { include: ["src/**"] } } },
        Whole: { props: { ...resolved, backend, app: { auth } } },
        Nested: { props: { backend, app: { auth } } },
      });
    }),
  local,
);

/** The message that the CLI prints when the plan stops. It prints a stack trace for any other error. */
const refusedBy =
  (stack: Test.ScratchStack) =>
  <A, E, R>(program: Effect.Effect<A, E, R>) =>
    stack.plan(program).pipe(
      Effect.exit,
      Effect.map((exit) => {
        if (Exit.isSuccess(exit)) return "planned";
        const error = Cause.squash(exit.cause);
        return isUserFacing(error) ? error.message : "a stack trace";
      }),
    );

test.provider(
  "a Layer for a function, route or component that is not on the lists stops the plan",
  (stack) =>
    Effect.gen(function* () {
      const refused = refusedBy(stack);
      const source = { main: import.meta.url };
      const Box = Convex.Component("box", { functions: [] });
      const Root = Convex.Server("Root", { functions: [], components: [Box] });
      const plan = (live: ReturnType<typeof Root.make>) =>
        refused(Root.deploy({ backend }).pipe(Effect.provide(live)));
      const BoxLive = Box.make(source, Layer.empty);
      expect(
        yield* plan(Root.make(source, Layer.mergeAll(PublishLive, LatestLive, VaultLive, BoxLive))),
      ).toContain(
        '"Root" does not list everything that its Layers implement. Add "press:publish" to `functions`, "GET /headlines" to `http`, and "vault" to `components`, or remove the extra Layers.',
      );
      expect(yield* plan(Root.make(source, Box.make(source, PublishLive)))).toContain(
        '"box" does not list everything that its Layers implement. Add "press:publish" to `functions`, or remove the extra Layers.',
      );
    }),
  local,
);

test.provider(
  "a Layer that is not the default export of its file stops the plan",
  (stack) =>
    Effect.gen(function* () {
      const refused = refusedBy(stack);
      const deploy = TwoLayers.deploy({ backend });
      expect(yield* refused(deploy.pipe(Effect.provide(TwoLayersLive)))).toBe("planned");
      expect(yield* refused(deploy.pipe(Effect.provide(OtherLive)))).toContain(
        'TwoLayers.ts has another Layer for "TwoLayers" as its default export, and Convex would run that one.',
      );
      const Root = Convex.Server("Root", { functions: [], components: [Archive] });
      const { href: archive } = new URL("./fixtures/server/archive.ts", import.meta.url);
      const otherArchive = Archive.make({ main: archive }, Layer.mergeAll(CopyLive, VaultLive));
      const root = Root.make({ main: import.meta.url }, otherArchive);
      expect(yield* refused(Root.deploy({ backend }).pipe(Effect.provide(root)))).toContain(
        'archive.ts has another Layer for "archive" as its default export, and Convex would run that one.',
      );
    }),
  local,
);

test.provider(
  "a Node.js action that cannot run where it is stops the plan and names the fix",
  (stack) =>
    Effect.gen(function* () {
      const refused = refusedBy(stack);
      const target = { backend };
      expect(
        yield* refused(SharedPrefix.deploy(target).pipe(Effect.provide(SharedPrefixLive))),
      ).toContain(
        '"hash:sha256" runs in Node.js and "hash:name" runs in Convex\'s default runtime.',
      );
      const both = yield* refused(BothUsed.deploy(target).pipe(Effect.provide(BothUsedLive)));
      expect(both).toContain('hash.live.ts imports "node:crypto"');
      expect(both).toContain("uses another implementation of that action: remove the import.");
      expect(yield* refused(OneFile.deploy(target).pipe(Effect.provide(OneFileLive)))).toContain(
        'OneFile.ts runs in Node.js, because it implements "random:hash". Such a file can export only Layers. Move "OneFile" to another file.',
      );
      expect(
        yield* refused(InComponent.deploy(target).pipe(Effect.provide(InComponentLive))),
      ).toContain("Convex runs no Node.js code in a component. Move the action to the app.");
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
 * What the types of the server push and `Convex.serve` refuse. It is
 * never run: the check is that each marked line is an error.
 */
export const refusedByTheTypes = (): ReadonlyArray<unknown> => [
  pushSource("FolderEffect", Effect.succeed({ backend, rootDir: "." })),
  pushSource("OnlySchema", { backend, schema: [Messages] }),
  pushSource("OnlyComponent", { backend, components: [Counter] }),
  pushSource("DeclaredEffect", Effect.succeed({ backend, functions: messageFunctions })),
  // @ts-expect-error choose a folder or a list
  pushSource("Both", { backend, rootDir: ".", functions: messageFunctions }),
  // @ts-expect-error an Effect must also choose exactly one source
  pushSource("BothEffect", Effect.succeed({ backend, rootDir: ".", functions: messageFunctions })),
  // @ts-expect-error npm components identify their own source
  Convex.Component("counter", { from: Counter.from }),
  // @ts-expect-error the provider's serialized app is not a declaration
  pushSource("Raw", { backend, rootDir: ".", app: { modules: [] } }),
  // @ts-expect-error a conventional project needs its directory
  pushSource("NoSource", { backend }),
  // @ts-expect-error a folder uses its own schema
  pushSource("Mixed", { backend, rootDir: ".", functions: MessagesLive, schema: [Messages] }),
  // @ts-expect-error folder bundling options belong in convex.json
  pushSource("NoApp", { backend, rootDir: ".", bundler: {} }),
  // A module under its own name, and a name with a folder.
  pushSource("Valid", {
    backend,
    functions: [...messageFunctions, countMessages],
    schema: [Messages],
    crons: AppCrons,
    http: AppHttp,
  }),
  pushSource("RoutesOnly", { backend, http: AppHttp }),
  pushSource("MissingHttpSource", {
    backend,
    // @ts-expect-error a folder export has no source file for a direct push
    http: Convex.http(Routes),
  }),
  pushSource("HttpInFunctions", {
    backend,
    // @ts-expect-error HTTP routes are separate from served functions
    functions: [AppHttp],
  }),
  pushSource("DeclarationInFunctions", {
    backend,
    // @ts-expect-error the declaration alone does not supply the implementation
    functions: [AddMessage],
  }),
  pushSource("MissingSource", {
    backend,
    // @ts-expect-error ordinary folder exports have no entry point for a direct push
    functions: [Convex.serve(AddMessage, MessagesLive)],
  }),
  pushSource("FunctionAsHttp", {
    backend,
    // @ts-expect-error HTTP routes require a router
    http: add,
  }),
  pushSource("TwoHttp", {
    backend,
    // @ts-expect-error HTTP takes one router
    http: [AppHttp, AppHttp],
  }),
  pushSource("TableInFunctions", {
    backend,
    // @ts-expect-error a table is not a served function
    functions: [Messages],
  }),
  pushSource("JobForNoModule", {
    backend,
    functions: messageFunctions,
    crons: [
      Convex.cronJob("tick", Duration.minutes(1), AddMessage, { channel: "cron", body: "tick" }),
      // @ts-expect-error `functions` does not include "ghost:run"
      Convex.cronJob("haunt", Duration.minutes(1), Ghost),
    ],
  }),
  pushSource("JobWithoutModules", {
    backend,
    crons: [
      // @ts-expect-error no function list supplies "messages:add"
      Convex.cronJob("tick", Duration.minutes(1), AddMessage, { channel: "cron", body: "tick" }),
    ],
  }),
  // Two mounts of the same package, with or without its API type.
  pushSource("ValidComponents", {
    backend,
    functions: hitFunctions,
    components: [Counter, SecondCounter] as const,
  }),
  pushSource("InvalidComponent", {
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
  pushSource("ValidLocalComponent", {
    backend,
    functions: auditFunctions,
    components: [Audit, Counter],
  }),
  pushSource("InvalidJob", {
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
  pushSource("unregistered", {
    backend,
    // @ts-expect-error a component with declarations needs a server to provide its implementation
    components: [Convex.Component("wrongFunction", { functions: [Append] })],
  }),
  Convex.Component("wrongJob", {
    functions: logFunctions,
    crons: [
      // @ts-expect-error the component does not include "messages:add"
      Convex.cronJob("tick", Duration.minutes(1), AddMessage, { channel: "cron", body: "tick" }),
    ],
  }),
  pushSource("AuthWithoutIssuer", {
    backend,
    functions: [whoami],
    auth: {
      providers: [
        // @ts-expect-error a custom JWT provider names its issuer
        { type: "customJwt", jwks: "data:text/plain,{}", algorithm: "RS256" },
      ],
    },
  }),
  pushSource("AuthWithAnotherAlgorithm", {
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
  Convex.serve(CountMessages, { main: import.meta.url }, MessagesLive),
  Layer.succeed(
    CountMessages,
    // @ts-expect-error a query cannot call a mutation
    Effect.fn(function* () {
      yield* Convex.run(AddMessage, { channel: "general", body: "" }).pipe(Effect.orDie);
      return 0;
    }),
  ),
];

type ListedMessages = FunctionReturnType<
  Convex.ApiFromFunctions<typeof messageFunctions>["messages"]["list"]
>;

/** What a client reads of a document. Never run, like {@link refusedByTheTypes}. */
export const documentOfAClient = (messages: ListedMessages): ReadonlyArray<unknown> => [
  messages[0]?.body satisfies string | undefined,
  messages[0]?._id satisfies string | undefined,
  // @ts-expect-error a document has only the fields of its table
  messages[0]?.bdoy,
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

layer(PlatformServices)("convex push request from served functions", (it) => {
  it.effect(
    "Convex discovers only declared endpoints before the handler Layers are built",
    () =>
      Effect.sync(() => {
        const http = serverHttp(HttpOnly, HttpOnlyLive);
        expect(http.getRoutes().map(([path, method]) => [method, path])).toEqual([
          ["GET", "/app-version"],
          ["GET", "/health"],
          ["POST", "/health"],
        ]);
        expect(http.lookup("/health", "DELETE")).toBeNull();
        expect(http.lookup("/health", "HEAD")?.[1]).toBe("GET");
        expect(http.lookup("/missing", "GET")).toBeNull();
        const ok = HttpServerResponse.text("ok");
        const router = Convex.http([
          HttpRouter.route("GET", "/items/:id", ok),
          HttpRouter.route("GET", "/items/:id/comments", ok),
          HttpRouter.route("GET", "/items/latest", ok),
          HttpRouter.route("POST", "/items/latest", ok),
        ]);
        expect(router.getRoutes()).toHaveLength(3);
        expect(router.lookup("/items/1/comments", "GET")?.[2]).toBe("/items/*");
        expect(router.lookup("/items/latest", "GET")?.[2]).toBe("/items/latest");
        expect(router.lookup("/items/1", "POST")).toBeNull();
        const optional = HttpRouter.route("GET", "/pages/:name?", ok);
        expect(Convex.http([optional]).lookup("/pages", "GET")?.[2]).toBe("/pages");
        expect(() => Convex.http([optional, optional])).toThrow("Duplicate HTTP action");
      }),
    local,
  );

  it.effect(
    "a folder and a direct push both export a native Convex HTTP router",
    () =>
      Effect.sync(() => {
        for (const router of [Convex.http(Routes), AppHttp]) {
          expect(router.lookup("/channels/general/messages", "GET")?.slice(1)).toEqual([
            "GET",
            "/channels/*",
          ]);
        }
        // A route that a library adds to the router of Effect routes keeps its own handler.
        const router = Convex.http(Routes);
        const callback = httpActionGeneric(async () => new Response("theirs"));
        router.route({ path: "/callback", method: "GET", handler: callback });
        expect(router.lookup("/callback", "GET")?.[0]).toBe(callback);
        expect(router.lookup("/elsewhere", "GET")).toBeNull();
        expect(router.lookup("/channels/general/messages", "DELETE")).toBeNull();
      }),
    local,
  );

  it.effect(
    "the app bundles isolate and Node modules separately and includes the schema, jobs and routes",
    () =>
      Effect.gen(function* () {
        const spec = yield* specOf(APP);
        expect(spec.crons?.jobs).toContainEqual({
          name: "weekly",
          path: "messages:add",
          args: { channel: "weekly", body: "monday" },
          schedule: { type: "cron", cron: "0 9 * * 1" },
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
        // No code of the app is in the bundle of the jobs.
        expect(sourceOf(request, "crons.js")).toContain("messages:add");
        expect(sourceOf(request, "crons.js")).not.toContain("messages:list");
        // The code of the Node.js module is in no bundle of the default runtime.
        expect(importsOf(request, "isolate")).toEqual([]);
        expect(importsOf(request, "node")).toEqual(["node:crypto"]);
        // `main: import.meta.url` is gone where the runtime throws on it.
        expect(sourceOf(request, "messages.js")).not.toContain("import.meta.url");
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
    "never substitutes a router from the same file for the selected router",
    () =>
      Effect.gen(function* () {
        const http = Convex.http({ main: AppHttp.main }, []);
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
        for (const both of [
          [add, nodeAction],
          [nodeAction, add],
        ])
          expect(yield* refused(both)).toContain(
            '"messages:touch" runs in Node.js and "messages:add" runs in Convex\'s default runtime. Convex runs all functions with the same prefix, here "messages:", in one runtime. Give the Node.js action another prefix, such as "messagesNode:touch".',
          );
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
        // the server push adds the config to the spec, where its outputs are resolved.
        const specWith = (config: Convex.AuthConfig) =>
          specOf({ functions: [whoami], auth: config }).pipe(
            Effect.map((spec): AppSpec => ({ ...spec, auth: config })),
          );
        const input = { spec: yield* specWith(auth) };
        const request = yield* buildPushRequest(input);
        expect(modulesOf(request)).toEqual(["isolate auth.config.js", "isolate identity.js"]);
        const source = sourceOf(request, "auth.config.js");
        expect(source).toContain("https://issuer.example/keys");
        expect(source).toContain("https://issuer.example");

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
        const sameName = Counter.mount({ name: "audit" });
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
        const request = yield* buildPushRequest({ spec });
        expect(request.componentDefinitions).toHaveLength(1);
        expect(request.appDefinition.dependencies).toEqual(
          request.componentDefinitions.map((d) => d.definitionPath),
        );
        expect(
          yield* refusal(
            specOf({
              functions: hitFunctions,
              components: [
                Convex.Component("local", { from: "./local/convex.config", main: import.meta.url }),
              ],
            }),
          ),
        ).toContain(
          "For a component of the app, pass `functions` and `schema` to `Convex.Component`.",
        );
      }),
    local,
  );

  it.effect(
    "a local component owns its schema and jobs and rejects invalid declarations",
    () =>
      Effect.gen(function* () {
        const spec = yield* specOf({ functions: auditFunctions, components: [AuditWithJob] });
        const request = yield* buildPushRequest({ spec });
        const [component] = request.componentDefinitions;
        expect(component?.schema).toBeTruthy();
        expect(component?.functions.map((m) => m.path)).toContain("crons.js");
        expect(modulesOf(request)).toEqual(["isolate audited.js"]);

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
        const alias = Counter.mount({ name: "secondCounter" });
        expect(getFunctionAddress(alias.api.public.add)).toEqual(
          getFunctionAddress(
            Convex.Component<typeof Counter.api>("secondCounter", {
              from: Counter.from,
              main: Counter.main,
            }).api.public.add,
          ),
        );
        const npm = yield* buildPushRequest({
          spec: yield* specOf({ components: [Counter, alias] }),
        });
        expect(npm.componentDefinitions.length).toBe(1);
        expect(npm.appDefinition.changedModules).toEqual([]);
      }),
    local,
  );
});
