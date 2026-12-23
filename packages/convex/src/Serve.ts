/**
 * `serve` is generic over every declaration, whose failure type is whatever
 * its error schema says: the error channels here are typed by `Handler`.
 * @effect-diagnostics anyUnknownInErrorContext:off
 */

import type { ProviderCollectionLike } from "alchemy/Provider";
import { RuntimeContext } from "alchemy/RuntimeContext";
import type { Stack } from "alchemy/Stack";
import { StackContext } from "alchemy/StackContext";
import { Stage } from "alchemy/Stage";
import type {
  FunctionVisibility,
  GenericDataModel,
  GenericMutationCtx,
  GenericQueryCtx,
  RegisteredAction,
  RegisteredMutation,
  RegisteredQuery,
} from "convex/server";
import {
  actionGeneric,
  internalActionGeneric,
  internalMutationGeneric,
  internalQueryGeneric,
  mutationGeneric,
  queryGeneric,
} from "convex/server";
import { ConvexError, type Value } from "convex/values";
import * as Cause from "effect/Cause";
import type { ConfigError } from "effect/Config";
import * as Config from "effect/Config";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import type * as HttpRouter from "effect/http/HttpRouter";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as EffectScheduler from "effect/Scheduler";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import type { ModulesOf } from "./Api.ts";
import {
  Auth,
  type FunctionDeclaration,
  type FunctionKind,
  type Handler,
  isNodeHandler,
  MutationCtx,
  MutationRunner,
  QueryCtx,
  QueryRunner,
  Reader,
  Scheduler,
  type ServicesOf,
  Writer,
} from "./Function.ts";
import { splitPath } from "./internal/layers/glue.ts";
import { actionServices, deploymentVariables, runtimeContext } from "./internal/runtime.ts";
import { CurrentLists } from "./internal/server/lists.ts";
import { fields, validator } from "./Value.ts";

/** One memo map and scope per isolate: a Layer is built once and shared by every function that uses it. */
const memoMap = Layer.makeMemoMapUnsafe();
const isolateScope = Scope.makeUnsafe();

/**
 * Queries and mutations run deterministically, and Convex limits their
 * timers. A fiber that yields resumes on a microtask instead of a timer.
 */
const deterministic = new EffectScheduler.MixedScheduler("sync");

/**
 * What a constructor may require beyond its own Layers: the providers of the
 * resources it declares, which only deploy uses, and the stack.
 */
export type DeclarationServices =
  | ProviderCollectionLike
  | Stack
  | Stage
  // HttpApiBuilder marks requirements resolved on each request, not at Layer construction.
  | HttpRouter.Request.From<"Requires", ServicesOf<"action">>;

/**
 * The services a constructor resolves resources and bindings with: the
 * runtime context, and the stack `Convex.Server` deployed it from.
 */
const runtimeServices = (): Layer.Layer<RuntimeContext | Stack | Stage, ConfigError> =>
  Layer.unwrap(
    Effect.gen(function* () {
      // Unset when the app was pushed without `functions`: nothing declares a
      // resource then, so the stack is never read.
      const name = yield* Config.String("ALCHEMY_STACK_NAME").pipe(Config.withDefault(""));
      const stage = yield* Config.String("ALCHEMY_STAGE").pipe(Config.withDefault(""));
      return Layer.mergeAll(
        Layer.succeed(RuntimeContext, runtimeContext),
        Layer.succeed(StackContext, { name, stage, bindings: {}, resources: {}, actions: {} }),
        Layer.succeed(Stage, stage),
      );
    }),
  );

/** Bindings use providers only during deployment. The runtime supplies the stack and stage. */
export const provideRuntime = <A>(layer: Layer.Layer<A, ConfigError, DeclarationServices>) =>
  // oxlint-disable-next-line effecttsgo/unsafe-effect-type-assertion -- provider lookups are deploy-only and HTTP request services arrive in actionServices(ctx).
  Layer.provide(layer as Layer.Layer<A, ConfigError, Stack | Stage>, runtimeServices());

const databaseServices = (ctx: GenericQueryCtx<GenericDataModel>) =>
  Context.make(Auth, ctx.auth).pipe(
    Context.add(QueryRunner, ctx.runQuery),
    Context.add(Reader, ctx.db),
  );

const queryServices = (
  ctx: GenericQueryCtx<GenericDataModel>,
): Context.Context<ServicesOf<"query">> => Context.add(databaseServices(ctx), QueryCtx, ctx);

const mutationServices = (
  ctx: GenericMutationCtx<GenericDataModel>,
): Context.Context<ServicesOf<"mutation">> =>
  databaseServices(ctx).pipe(
    Context.add(MutationCtx, ctx),
    Context.add(Writer, ctx.db),
    Context.add(Scheduler, ctx.scheduler),
    Context.add(MutationRunner, ctx.runMutation),
  );

type Visibility<F extends FunctionDeclaration> = F["internal"] extends true ? "internal" : "public";
type Encoded<S> = S extends Schema.Top ? S["Encoded"] : null;

/** The Convex function `serve` registers for a declaration. */
export type Served<F extends FunctionDeclaration> = F["kind"] extends "query"
  ? RegisteredQuery<Visibility<F>, F["args"]["Encoded"], Promise<Encoded<F["returns"]>>>
  : F["kind"] extends "mutation"
    ? RegisteredMutation<Visibility<F>, F["args"]["Encoded"], Promise<Encoded<F["returns"]>>>
    : RegisteredAction<Visibility<F>, F["args"]["Encoded"], Promise<Encoded<F["returns"]>>>;

// Let the SDK infer ctx for each kind. A query and a mutation share read
// capabilities, but only the matching native context is available.
const register = (
  fn: FunctionDeclaration,
  invoke: <K extends FunctionKind>(
    kind: K,
    services: Context.Context<ServicesOf<K>>,
    args: unknown,
  ) => Promise<unknown>,
) => {
  const validators = {
    args: fields(fn.args),
    ...(fn.returns === undefined ? {} : { returns: validator(fn.returns) }),
  };
  switch (fn.kind) {
    case "query":
      return (fn.internal ? internalQueryGeneric : queryGeneric)({
        ...validators,
        handler: (ctx, args) => invoke("query", queryServices(ctx), args),
      });
    case "mutation":
      return (fn.internal ? internalMutationGeneric : mutationGeneric)({
        ...validators,
        handler: (ctx, args) => invoke("mutation", mutationServices(ctx), args),
      });
    case "action":
      return (fn.internal ? internalActionGeneric : actionGeneric)({
        ...validators,
        handler: (ctx, args) => invoke("action", actionServices(ctx), args),
      });
  }
};

/** Turn a failed run into what Convex reports: a typed failure as `ConvexError`, a defect as an `Error`. */
const toThrown = (fn: FunctionDeclaration, cause: Cause.Cause<unknown>) =>
  Effect.gen(function* () {
    const failure = Cause.findErrorOption(cause);
    if (Option.isSome(failure) && fn.error !== undefined) {
      const data = yield* Schema.encodeUnknownEffect(fn.error)(failure.value).pipe(Effect.option);
      if (Option.isSome(data)) return new ConvexError(data.value as Value);
    }
    return new Error(Cause.pretty(cause));
  });

type Declaration = FunctionDeclaration & Context.Key<any, any>;
type Implementation<F extends Declaration> = Layer.Layer<
  F["Identifier"],
  ConfigError,
  DeclarationServices
>;

export interface ServeOptions {
  /** Pass `import.meta.url` in the file that exports the served function. */
  readonly main: string;
  /** Node.js runs actions only. Keep Node.js code in a separate source file. */
  readonly runtime?: "default" | "node";
}

/** @internal */
export const FunctionSource = Symbol.for("@alchemy.run/convex/FunctionSource");

/** Where a function is served, and what it is. An ordinary Convex function has no schemas. */
export type FunctionEntry = Pick<FunctionDeclaration, "kind" | "path" | "internal">;

/** A registered function that Alchemy can locate and bundle for a direct push. */
export interface ServedFunction<F extends FunctionEntry = FunctionEntry, Registered = unknown> {
  readonly [FunctionSource]: ServeOptions & {
    readonly fn: F;
    /** Only a type: what Convex registered, which `Convex.api` takes the arguments and the result from. */
    readonly registered?: Registered;
    /** Absent for an ordinary Convex function. */
    readonly layer?: Layer.Layer<any, ConfigError, DeclarationServices>;
    /** The export of `main` that serves it, when Alchemy generated `main`. @internal */
    readonly exportName?: string;
  };
}

/** A function made with Convex's own `query`, `mutation` or `action`. */
export type ConvexFunction =
  | RegisteredQuery<FunctionVisibility, any, any>
  | RegisteredMutation<FunctionVisibility, any, any>
  | RegisteredAction<FunctionVisibility, any, any>;

/** The declarations in a list of served functions, including their literal paths. */
export type DeclarationsOf<Fns extends ReadonlyArray<ServedFunction>> =
  Fns[number][typeof FunctionSource]["fn"];

const isConvexFunction = (value: unknown): value is ConvexFunction =>
  Predicate.hasProperty(value, "isQuery") ||
  Predicate.hasProperty(value, "isMutation") ||
  Predicate.hasProperty(value, "isAction");

const kindOf = (fn: ConvexFunction): FunctionKind =>
  "isQuery" in fn ? "query" : "isMutation" in fn ? "mutation" : "action";

/**
 * The functions of a list by module and export name, as the files of a
 * `convex/` folder export them. A test library that loads modules takes it.
 *
 * **Example:** Test with `convex-test`
 * ```typescript
 * const app = defineTestApp({ schema: Convex.schema(Messages) });
 * const { api, internal, createTest } = app.defineModules(Convex.modules(functions));
 *
 * const t = createTest();
 * await t.mutation(api.messages.add, { channel: "general", body: "hello" });
 * ```
 */
export const modules = <const Fns extends ReadonlyArray<ServedFunction>>(
  functions: Fns,
): ModulesOf<Fns> => {
  // Maps, so that a module named `constructor` is a module like any other.
  const byModule = new Map<string, Map<string, ServedFunction>>();
  for (const served of functions) {
    const { module, name } = splitPath(served[FunctionSource].fn.path);
    const exports = byModule.get(module) ?? new Map<string, ServedFunction>();
    byModule.set(module, exports.set(name, served));
  }
  return Object.fromEntries(
    [...byModule].map(([module, exports]) => [module, Object.fromEntries(exports)]),
  ) as ModulesOf<Fns>;
};

/** @internal */
export const isServedFunction = (value: unknown): value is ServedFunction =>
  Predicate.hasProperty(value, FunctionSource);

/**
 * Register a declared function with Convex, implemented by `layer`. Export
 * it from a file in `convex/` under the declaration's path: `messages:list`
 * is the `list` export of `convex/messages.ts`.
 *
 * Convex checks the arguments' encoded shape before the handler runs, and
 * the handler decodes them with the declaration's schema. A typed failure
 * reaches the caller as a `ConvexError` holding the encoded value, and rolls
 * a mutation back.
 *
 * The Layer is built once per Convex isolate, the first time any function
 * that uses it runs, and shared by every function it provides.
 *
 * ### Serving Functions
 * **Example:** `convex/messages.ts`
 * ```typescript
 * import { MessagesLive } from "../src/messages.live.ts";
 * import { AddMessage, ListMessages } from "../src/messages.ts";
 *
 * export const list = Convex.serve(ListMessages, MessagesLive);
 * export const add = Convex.serve(AddMessage, MessagesLive);
 * ```
 *
 * ### Deploying without a functions folder
 * Prefer declarations in `Convex.Server` and pass their handlers to `.make()`.
 * For existing served exports, list them directly alongside the declarations.
 * Their source modules already provide their implementations.
 *
 * **Example:** `src/messages.live.ts`
 * ```typescript
 * const here = { main: import.meta.url };
 * export const add = Convex.serve(AddMessage, here, AddMessageLive);
 * export const list = Convex.serve(ListMessages, here, ListMessagesLive);
 * export const messageFunctions = [add, list] as const;
 * ```
 *
 * ### Serving ordinary Convex functions
 * Give a function from a library, or one you have not moved to Effect yet,
 * the path to serve it under. It runs unchanged. Export it from the file
 * that supplies `main`.
 *
 * **Example:** Convex Auth in `src/auth.ts`
 * ```typescript
 * const here = { main: import.meta.url };
 * const Auth = Convex.Component<AuthApi>("auth", { ...here, from: "@convex-dev/auth/convex.config" });
 * export const { signOut, refreshSession } = setupConvexAuth({ component: Auth.api });
 * export const authFunctions = [
 *   Convex.serve("auth:signOut", here, signOut),
 *   Convex.serve("auth:refreshSession", here, refreshSession),
 * ] as const;
 * ```
 *
 * @primitive
 * @product Functions
 */
export function serve<F extends Declaration>(fn: F, layer: Implementation<F>): Served<F>;
export function serve<F extends Declaration>(
  fn: F,
  options: ServeOptions,
  layer: Implementation<F>,
): Served<F> & ServedFunction<F, Served<F>>;
export function serve<const Path extends string, F extends ConvexFunction>(
  path: Path,
  options: ServeOptions,
  fn: F,
): F & ServedFunction<FunctionEntry & { readonly path: Path }, F>;
export function serve<F extends Declaration>(
  fn: F | string,
  second: Implementation<F> | ServeOptions,
  third?: Implementation<F> | ConvexFunction,
): Served<F> | ConvexFunction {
  const options = third === undefined || Layer.isLayer(second) ? undefined : second;
  const layer = third ?? second;
  if (typeof fn === "string" || !Layer.isLayer(layer)) {
    if (typeof fn !== "string" || options === undefined || !isConvexFunction(layer)) {
      throw new Error(
        "Pass `Convex.serve` a declaration and its Layer, or a path, `{ main }` and a Convex query, mutation or action.",
      );
    }
    if (isServedFunction(layer)) {
      // The path is kept on the function, so it has one.
      throw new Error(
        `This function is already served as "${layer[FunctionSource].fn.path}", so it cannot also be served as "${fn}". Make a second function for the second path.`,
      );
    }
    const entry: FunctionEntry = { path: fn, kind: kindOf(layer), internal: "isInternal" in layer };
    return Object.defineProperty(layer, FunctionSource, { value: { ...options, fn: entry } });
  }
  // Built once per isolate, on first use: it reads the deployment's variables.
  let provided: Layer.Layer<F["Identifier"], ConfigError, never> | undefined;
  const program = <K extends FunctionKind>(
    services: Context.Context<ServicesOf<K>>,
    rawArgs: unknown,
  ) =>
    Effect.gen(function* () {
      // A binding's constructor reads what it bound at deploy from these.
      // Declaring a resource needs its provider only at deploy.
      provided ??= provideRuntime(layer as Implementation<F>);
      const context = yield* Layer.buildWithMemoMap(provided, memoMap, isolateScope);
      const service = Context.get(context, fn);
      const handler: Handler<K, any, any, any> = isNodeHandler(service) ? service.handler : service;
      const args = yield* Schema.decodeUnknownEffect(fn.args)(rawArgs).pipe(Effect.orDie);
      const lists = Context.get(context, CurrentLists);
      const value = yield* handler(args).pipe(
        Effect.provideContext(Context.add(services, CurrentLists, lists)),
      );
      return fn.returns === undefined
        ? null
        : yield* Schema.encodeEffect(fn.returns)(value).pipe(Effect.orDie);
    });

  const registered = register(fn, async (kind, services, rawArgs) => {
    // Bindings check this to skip their deploy-time wiring. Set here, not at
    // import: the deploying program imports this module too.
    globalThis.__ALCHEMY_RUNTIME__ = true;
    const configured = program(services, rawArgs).pipe(
      Effect.provideService(ConfigProvider.ConfigProvider, deploymentVariables),
    );
    const exit = await Effect.runPromiseExit(
      kind === "action"
        ? configured
        : configured.pipe(Effect.provideService(EffectScheduler.Scheduler, deterministic)),
    );
    if (Exit.isSuccess(exit)) return exit.value;
    // Convex learns of a failure only by a throw: this is the boundary.
    throw await Effect.runPromise(toThrown(fn, exit.cause));
  });
  if (options !== undefined) {
    Object.defineProperty(registered, FunctionSource, { value: { ...options, fn, layer } });
  }
  return registered;
}
