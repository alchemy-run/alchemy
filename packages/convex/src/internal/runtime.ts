import type { ProviderCollectionLike } from "alchemy/Provider";
import {
  type BaseRuntimeContext,
  RuntimeContext,
  unpackEnvValue,
  unwrapRedactedMarker,
} from "alchemy/RuntimeContext";
import type { Stack } from "alchemy/Stack";
import { StackContext } from "alchemy/StackContext";
import { Stage } from "alchemy/Stage";
import type { GenericActionCtx, GenericMutationCtx, GenericQueryCtx } from "convex/server";
import type * as Clock from "effect/Clock";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Console from "effect/Console";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as EffectScheduler from "effect/Scheduler";
import * as Scope from "effect/Scope";
import {
  ActionRunner,
  Auth,
  type FunctionDeclaration,
  type FunctionKind,
  FunctionMeta,
  MutationAuth,
  MutationRunner,
  QueryRunner,
  Reader,
  RequestMeta,
  Scheduler,
  type ServicesOf,
  StorageActions,
  StorageReader,
  StorageWriter,
  TransactionMeta,
  VectorSearch,
  Writer,
} from "../Function.ts";

/** What `serve` and `http` share: how Effect runs inside a Convex function. */

export type AnyCtx = GenericQueryCtx<any> &
  Partial<GenericMutationCtx<any>> &
  Partial<GenericActionCtx<any>>;

/** One memo map and scope per isolate: a Layer is built once and shared by every function that uses it. */
export const memoMap = Layer.makeMemoMapUnsafe();
export const isolateScope = Scope.makeUnsafe();

/**
 * Queries and mutations run deterministically, and Convex limits their
 * timers. A fiber that yields resumes on a microtask instead of a timer.
 */
export const deterministic = new EffectScheduler.MixedScheduler("sync");

/**
 * Convex stops caching a query that reads the time, and Effect's logging and
 * spans read it through the `Clock`'s unsafe accessors. A query runs with a
 * `Clock` whose unsafe accessors return 0, so logging keeps it cached. The
 * effectful ones (`Clock.currentTimeMillis`) read the real time, which is how
 * a query opts out of the cache on purpose.
 */
export const queryClock: Clock.Clock = {
  currentTimeMillisUnsafe: () => 0,
  currentTimeNanosUnsafe: () => 0n,
  monotonicTimeNanosUnsafe: () => 0n,
  // oxlint-disable-next-line effecttsgo/global-date-in-effect -- reading the time is what opts a query out of Convex's cache
  currentTimeMillis: Effect.sync(() => Date.now()),
  // oxlint-disable-next-line effecttsgo/global-date-in-effect -- as above
  currentTimeNanos: Effect.sync(() => BigInt(Date.now()) * 1_000_000n),
  // oxlint-disable-next-line effecttsgo/global-date-in-effect -- as above
  monotonicTimeNanos: Effect.sync(() => BigInt(Date.now()) * 1_000_000n),
  // Effect.sleep resolves the ambient Clock, so it would recurse into this.
  sleep: (duration) =>
    Effect.callback<void>((resume) => {
      // oxlint-disable-next-line effecttsgo/global-timers-in-effect -- Effect.sleep would resolve this Clock and recurse
      const handle = setTimeout(() => resume(Effect.void), Duration.toMillis(duration));
      return Effect.sync(() => clearTimeout(handle));
    }),
};

/**
 * Effect's default logger writes every level with `console.log`. Convex shows
 * a function's logs by their console method, so each level goes to its own.
 */
export const convexLogger = Logger.make((options) => {
  const console = options.fiber.getRef(Console.Console);
  const output = Logger.formatStructured.log(options);
  switch (options.logLevel) {
    case "Trace":
    case "Debug":
      return console.debug(output);
    case "Info":
      return console.info(output);
    case "Warn":
      return console.warn(output);
    case "Error":
    case "Fatal":
      return console.error(output);
    default:
      return console.log(output);
  }
});

/**
 * `Config` over the deployment's environment variables. Effect's default
 * provider reads `import.meta`, which Convex's runtime lacks, and lists
 * `process.env`, which Convex only answers by name. So each name is read
 * on its own: `Config.String("API_URL")` reads `process.env.API_URL`, with
 * a value `Convex.Functions` bound from a constructor's `Config` unwrapped.
 */
export const deploymentVariables = ConfigProvider.make((path) => {
  const value = process.env[path.map(String).join("_")];
  // A secret Alchemy set is marker-packed; Config reads the plain value.
  return Effect.succeed(
    value === undefined || value === ""
      ? undefined
      : ConfigProvider.makeValue(unwrapRedactedMarker(value)),
  );
});

/**
 * What Alchemy bindings read at runtime: the variables `Convex.Functions`
 * set on the deployment when it ran the constructors at deploy.
 */
export const runtimeContext: BaseRuntimeContext = {
  Type: "Convex.Functions",
  id: "Convex.Functions",
  env: {},
  get: <T>(key: string) =>
    // oxlint-disable-next-line effecttsgo/process-env-in-effect -- the raw value: Config would unwrap what unpackEnvValue decodes
    Effect.sync(() => unpackEnvValue<T>(process.env[key])),
  // `yield* output` sets, then gets. The value was set at deploy, so setting
  // here only names the key.
  set: (key) => Effect.succeed(key),
};

/**
 * What a constructor may require beyond its own Layers: the providers of the
 * resources it declares, which only deploy uses, and the stack.
 */
export type DeclarationServices = ProviderCollectionLike | Stack | Stage;

/**
 * The services a constructor resolves resources and bindings with: the
 * runtime context, and the stack `Convex.Functions` deployed it from.
 */
export const runtimeServices = (): Layer.Layer<RuntimeContext | Stack | Stage> => {
  // Unset when the app was pushed without `functions`: nothing declares a
  // resource then, so the stack is never read.
  const name = process.env.ALCHEMY_STACK_NAME ?? "";
  const stage = process.env.ALCHEMY_STAGE ?? "";
  return Layer.mergeAll(
    Layer.succeed(RuntimeContext, runtimeContext),
    Layer.succeed(StackContext, { name, stage, bindings: {}, resources: {}, actions: {} }),
    Layer.succeed(Stage, stage),
  );
};

/**
 * The services a function of `kind` runs with. The handler's type only lets
 * it ask for these, so the context covers what it needs.
 */
export const servicesOf = (
  kind: FunctionDeclaration["kind"],
  ctx: AnyCtx,
): Context.Context<ServicesOf<FunctionKind>> => {
  // Every kind authenticates, reads files and knows what's running.
  const common = Context.make(Auth, ctx.auth).pipe(
    Context.add(StorageReader, ctx.storage),
    Context.add(FunctionMeta, ctx.meta),
    Context.add(QueryRunner, (reference, args) => ctx.runQuery(reference, args)),
  );
  switch (kind) {
    case "query":
      return common.pipe(
        Context.add(Reader, ctx.db),
        Context.add(TransactionMeta, ctx.meta),
      ) as Context.Context<ServicesOf<FunctionKind>>;
    case "mutation": {
      const mutation = ctx as unknown as GenericMutationCtx<any>;
      return common.pipe(
        Context.add(Reader, mutation.db),
        Context.add(Writer, mutation.db),
        Context.add(Scheduler, mutation.scheduler),
        Context.add(MutationAuth, mutation.auth),
        Context.add(MutationRunner, (reference, args) => mutation.runMutation(reference, args)),
        Context.add(StorageWriter, mutation.storage),
        Context.add(TransactionMeta, mutation.meta),
        Context.add(RequestMeta, mutation.meta),
      ) as Context.Context<ServicesOf<FunctionKind>>;
    }
    case "action": {
      const action = ctx as unknown as GenericActionCtx<any>;
      return common.pipe(
        Context.add(Scheduler, action.scheduler),
        Context.add(MutationRunner, (reference, args) => action.runMutation(reference, args)),
        Context.add(ActionRunner, (reference, args) => action.runAction(reference, args)),
        Context.add(StorageWriter, action.storage),
        Context.add(StorageActions, action.storage),
        Context.add(VectorSearch, (table, index, query) =>
          action.vectorSearch(table, index, query),
        ),
        Context.add(RequestMeta, action.meta),
        Context.add(RuntimeContext, runtimeContext),
      ) as Context.Context<ServicesOf<FunctionKind>>;
    }
  }
};
