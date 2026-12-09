import type { RuntimeContext } from "alchemy/RuntimeContext";
import type {
  Auth as ConvexAuth,
  FunctionReference,
  FunctionReturnType,
  GenericDatabaseReader,
  GenericDatabaseWriter,
  MutationAuth as ConvexMutationAuth,
  MutationMeta,
  OptionalRestArgs,
  QueryMeta,
  Scheduler as ConvexScheduler,
  SignJwtOptions,
  StorageActionWriter,
  StorageReader as ConvexStorageReader,
  StorageWriter as ConvexStorageWriter,
  UserIdentity,
} from "convex/server";
import { makeFunctionReference } from "convex/server";
import type { GenericId, Value } from "convex/values";
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type {
  AnyMiddleware,
  MiddlewareDeclaration,
  MiddlewareErrorOf,
  ProvidesOf,
} from "./Middleware.ts";

/** A schema Convex functions use: no services needed to encode or decode it. */
export type Codec = Schema.Codec<any, any, never, never>;

export type FunctionKind = "query" | "mutation" | "action";

/** The database, as a query or mutation reads it. Yield a {@link Table}'s methods rather than this. */
export class Reader extends Context.Service<Reader, GenericDatabaseReader<any>>()(
  "Convex.Reader",
) {}

/** The database, as a mutation writes it. */
export class Writer extends Context.Service<Writer, GenericDatabaseWriter<any>>()(
  "Convex.Writer",
) {}

/** Convex's scheduler, in a mutation or action. See {@link schedule}. */
export class Scheduler extends Context.Service<Scheduler, ConvexScheduler>()("Convex.Scheduler") {}

/** The caller's identity. See {@link identity}. */
export class Auth extends Context.Service<Auth, ConvexAuth>()("Convex.Auth") {}

/** Signs JWTs as this deployment, in a mutation. See {@link signJwt}. */
export class MutationAuth extends Context.Service<MutationAuth, ConvexMutationAuth>()(
  "Convex.MutationAuth",
) {}

/** Runs a query, in any function. See {@link run}. */
export class QueryRunner extends Context.Service<
  QueryRunner,
  (reference: FunctionReference<"query", any>, args: any) => Promise<unknown>
>()("Convex.QueryRunner") {}

/** Runs a mutation, from a mutation or an action. See {@link run}. */
export class MutationRunner extends Context.Service<
  MutationRunner,
  (reference: FunctionReference<"mutation", any>, args: any) => Promise<unknown>
>()("Convex.MutationRunner") {}

/** Runs an action, from an action. See {@link run}. */
export class ActionRunner extends Context.Service<
  ActionRunner,
  (reference: FunctionReference<"action", any>, args: any) => Promise<unknown>
>()("Convex.ActionRunner") {}

/** File storage, as every function reads it. See `Convex.Storage`. */
export class StorageReader extends Context.Service<StorageReader, ConvexStorageReader>()(
  "Convex.StorageReader",
) {}

/** File storage, as a mutation or action writes it. */
export class StorageWriter extends Context.Service<StorageWriter, ConvexStorageWriter>()(
  "Convex.StorageWriter",
) {}

/** Storing and reading file contents, in an action. */
export class StorageActions extends Context.Service<StorageActions, StorageActionWriter>()(
  "Convex.StorageActions",
) {}

/** Vector search, in an action. See a table's `vectorSearch`. */
export class VectorSearch extends Context.Service<
  VectorSearch,
  (table: string, index: string, query: any) => Promise<Array<{ _id: any; _score: number }>>
>()("Convex.VectorSearch") {}

/** The running function and its deployment. See `Convex.Meta`. */
export class FunctionMeta extends Context.Service<
  FunctionMeta,
  Pick<QueryMeta, "getFunctionMetadata" | "getDeploymentMetadata">
>()("Convex.FunctionMeta") {}

/** The transaction a query or mutation runs in. */
export class TransactionMeta extends Context.Service<
  TransactionMeta,
  Pick<QueryMeta, "getTransactionMetrics" | "getSnapshotTs">
>()("Convex.TransactionMeta") {}

/** The request a mutation or action serves. */
export class RequestMeta extends Context.Service<
  RequestMeta,
  Pick<MutationMeta, "getRequestMetadata">
>()("Convex.RequestMeta") {}

/**
 * What each kind of function may use, which is what Convex gives it. A query
 * reads; a mutation reads, writes and schedules, all in one transaction; an
 * action calls other functions and the clients of Alchemy bindings, which is
 * what `RuntimeContext` stands for. A handler that asks for more doesn't
 * type-check.
 */
export type ServicesOf<Kind extends FunctionKind> = Kind extends "query"
  ? Reader | Auth | QueryRunner | StorageReader | FunctionMeta | TransactionMeta
  : Kind extends "mutation"
    ? | Reader
      | Writer
      | Scheduler
      | Auth
      | MutationAuth
      | QueryRunner
      | MutationRunner
      | StorageReader
      | StorageWriter
      | FunctionMeta
      | TransactionMeta
      | RequestMeta
    : | QueryRunner
      | MutationRunner
      | ActionRunner
      | Scheduler
      | Auth
      | StorageReader
      | StorageWriter
      | StorageActions
      | VectorSearch
      | FunctionMeta
      | RequestMeta
      | RuntimeContext;

/** The service that runs a function of `Kind`. */
export type RunnerOf<Kind extends FunctionKind> = Kind extends "query"
  ? QueryRunner
  : Kind extends "mutation"
    ? MutationRunner
    : ActionRunner;

type ValueOf<S> = S extends Codec ? S["Type"] : void;
type FailureOf<S> = S extends Codec ? S["Type"] : never;

/**
 * The function a declaration's Layer provides. Besides its declared failure
 * it may fail with `SchemaError`, as a table write or a call does when a
 * value fails its schema's checks; the caller then gets an undeclared error.
 */
export type Handler<
  Kind extends FunctionKind,
  Args extends Codec,
  Returns extends Codec | undefined,
  Error extends Codec | undefined,
  Middleware extends ReadonlyArray<AnyMiddleware> = [],
> = (
  args: Args["Type"],
) => Effect.Effect<
  ValueOf<Returns>,
  FailureOf<Error> | Schema.SchemaError,
  ServicesOf<Kind> | ProvidesOf<Middleware>
>;

/** Middleware a function of `Kind` may list: what it reads, the kind has. */
export type MiddlewareFor<Kind extends FunctionKind> = AnyMiddleware &
  MiddlewareDeclaration<any, any, ServicesOf<Kind>>;

/** What a declaration says about its function: kind, path and schemas. */
export interface FunctionDeclaration<
  Kind extends FunctionKind = FunctionKind,
  Path extends string = string,
  Args extends Codec = Codec,
  Returns extends Codec | undefined = Codec | undefined,
  Error extends Codec | undefined = Codec | undefined,
  Internal extends boolean = boolean,
  Middleware extends ReadonlyArray<AnyMiddleware> = ReadonlyArray<AnyMiddleware>,
> {
  readonly kind: Kind;
  /** Where Convex serves it: `<file>:<export>`, such as `messages:list`. */
  readonly path: Path;
  readonly args: Args;
  readonly returns: Returns;
  readonly error: Error;
  /** An internal function can only be called by other functions. */
  readonly internal: Internal;
  /** What runs around the handler, outermost first. */
  readonly middleware: Middleware;
}

export interface FunctionSpec<
  Args extends Codec,
  Returns extends Codec | undefined,
  Error extends Codec | undefined,
  Internal extends boolean,
  Middleware extends ReadonlyArray<AnyMiddleware> = [],
> {
  /** The arguments, as an object schema such as `Schema.Struct`. */
  readonly args: Args;
  /** What the function returns. Omit it for a function that returns nothing. */
  readonly returns?: Returns;
  /** What the function fails with. Callers get the decoded value as a typed failure. */
  readonly error?: Error;
  /**
   * Only other functions may call it: not a browser, a Worker or a Lambda.
   * @default false
   */
  readonly internal?: Internal;
  /**
   * Middleware that runs around the handler, outermost first. The handler
   * gets the services it provides, and callers decode its errors.
   */
  readonly middleware?: Middleware;
}

/** The value a function returns. */
export type Success<F extends FunctionDeclaration> = ValueOf<F["returns"]>;
/** The typed failure a function fails with. */
export type Failure<F extends FunctionDeclaration> =
  | FailureOf<F["error"]>
  | MiddlewareErrorOf<F["middleware"]>;

/** Every schema a function's failure may encode with: its own, then its middleware's. */
export const failureSchemas = (fn: FunctionDeclaration): ReadonlyArray<Codec> =>
  [fn.error, ...fn.middleware.map((middleware) => middleware.error)].filter(
    (schema): schema is Codec => schema !== undefined,
  );
/** The arguments a function takes. */
export type Args<F extends FunctionDeclaration> = F["args"]["Type"];

/** The called function threw. Its `ConvexError` data, if any, decodes to the typed failure. */
class CallRejected extends Data.TaggedError("CallRejected")<{ readonly cause: unknown }> {}

const referenceTo = (fn: FunctionDeclaration) => makeFunctionReference<FunctionKind>(fn.path);

/** A thrown `ConvexError`, recognised by name like Convex's own client does. */
export const convexErrorData = (error: unknown): Option.Option<unknown> =>
  typeof error === "object" &&
  error !== null &&
  (error as { name?: unknown }).name === "ConvexError" &&
  "data" in error
    ? Option.some((error as { data: unknown }).data)
    : Option.none();

/** Decode a function's typed failure from a `ConvexError`'s data, or die. */
export const decodeFailure = <F extends FunctionDeclaration>(
  fn: F,
  data: unknown,
  cause: unknown,
): Effect.Effect<never, Failure<F>> =>
  Effect.forEach(failureSchemas(fn), (schema) =>
    Schema.decodeUnknownEffect(schema)(data).pipe(Effect.option),
  ).pipe(
    Effect.flatMap((decoded) => {
      const failure = decoded.find(Option.isSome);
      return failure === undefined ? Effect.die(cause) : Effect.fail(failure.value as Failure<F>);
    }),
  );

/** Decode a function's result, or die: the deployed code returned another shape. */
export const decodeSuccess = <F extends FunctionDeclaration>(
  fn: F,
  value: unknown,
): Effect.Effect<Success<F>> =>
  fn.returns === undefined
    ? Effect.succeed(undefined as Success<F>)
    : (Schema.decodeUnknownEffect(fn.returns)(value).pipe(Effect.orDie) as Effect.Effect<
        Success<F>
      >);

/** Encode a call's arguments. A value that fails the schema's checks fails the call. */
export const encodeArgs = <F extends FunctionDeclaration>(fn: F, args: Args<F>) =>
  Schema.encodeEffect(fn.args)(args) as Effect.Effect<Record<string, Value>, Schema.SchemaError>;

/**
 * Call a query, mutation or action, typed by its declaration. Any function
 * may run a query; a mutation may also run a mutation, in its own
 * transaction; an action may run all three, each its own transaction.
 *
 * **Example:** Read, then write, from an action
 * ```typescript
 * const messages = yield* Convex.run(ListMessages, { channel: "general" });
 * yield* Convex.run(AddMessage, { channel: "general", body: "summary" });
 * ```
 */
export const run = Effect.fn(function* <F extends FunctionDeclaration>(fn: F, args: Args<F>) {
  const encoded = yield* encodeArgs(fn, args);
  const reference = referenceTo(fn);
  // Each runner takes a reference of its own kind, which `fn.kind` picked.
  const call = (
    fn.kind === "query"
      ? yield* QueryRunner
      : fn.kind === "mutation"
        ? yield* MutationRunner
        : yield* ActionRunner
  ) as (reference: FunctionReference<any>, args: unknown) => Promise<unknown>;
  const value = yield* Effect.tryPromise({
    try: () => call(reference as FunctionReference<any>, encoded),
    catch: (cause) => new CallRejected({ cause }),
  }).pipe(
    Effect.catchTag("CallRejected", ({ cause }) =>
      Option.match(convexErrorData(cause), {
        onNone: () => Effect.die(cause),
        onSome: (data) => decodeFailure(fn, data, cause),
      }),
    ),
  );
  return yield* decodeSuccess(fn, value);
}) as <F extends FunctionDeclaration>(
  fn: F,
  args: Args<F>,
) => Effect.Effect<Success<F>, Failure<F> | Schema.SchemaError, RunnerOf<F["kind"]>>;

/**
 * Call a function Alchemy didn't declare, such as one in a component or a
 * plain Convex function, by its reference. Arguments and result are Convex
 * values, as the reference types them.
 *
 * **Example:** Call a component's mutation
 * ```typescript
 * yield* Convex.runMutation(components.counter.lib.increment, { name: "visits" });
 * ```
 */
export const runQuery = <Ref extends FunctionReference<"query", "public" | "internal">>(
  reference: Ref,
  ...args: OptionalRestArgs<Ref>
): Effect.Effect<FunctionReturnType<Ref>, never, QueryRunner> =>
  QueryRunner.use((call) => Effect.promise(() => call(reference, args[0] ?? {}))) as never;

/** Call a mutation Alchemy didn't declare. See {@link runQuery}. */
export const runMutation = <Ref extends FunctionReference<"mutation", "public" | "internal">>(
  reference: Ref,
  ...args: OptionalRestArgs<Ref>
): Effect.Effect<FunctionReturnType<Ref>, never, MutationRunner> =>
  MutationRunner.use((call) => Effect.promise(() => call(reference, args[0] ?? {}))) as never;

/** Call an action Alchemy didn't declare. See {@link runQuery}. */
export const runAction = <Ref extends FunctionReference<"action", "public" | "internal">>(
  reference: Ref,
  ...args: OptionalRestArgs<Ref>
): Effect.Effect<FunctionReturnType<Ref>, never, ActionRunner> =>
  ActionRunner.use((call) => Effect.promise(() => call(reference, args[0] ?? {}))) as never;

export interface ScheduleOptions {
  /** How long to wait. @default 0 */
  readonly after?: Duration.Input;
  /** When to run it. Overrides `after`. */
  readonly at?: Date;
}

/**
 * Run a mutation or action later. From a mutation it is scheduled only if the
 * mutation commits, so it is how a transaction starts a side effect.
 *
 * **Example:** Notify once the message is stored
 * ```typescript
 * const id = yield* Messages.insert({ channel, body });
 * yield* Convex.schedule(Notify, { id });
 * ```
 */
export const schedule = Effect.fn(function* <F extends FunctionDeclaration<"mutation" | "action">>(
  fn: F,
  args: Args<F>,
  options: ScheduleOptions = {},
) {
  const scheduler = yield* Scheduler;
  const encoded = yield* encodeArgs(fn, args);
  const reference = referenceTo(fn) as FunctionReference<"mutation" | "action">;
  return yield* Effect.promise(() =>
    options.at !== undefined
      ? scheduler.runAt(options.at, reference, encoded)
      : scheduler.runAfter(Duration.toMillis(options.after ?? 0), reference, encoded),
  );
}) as <F extends FunctionDeclaration<"mutation" | "action">>(
  fn: F,
  args: Args<F>,
  options?: ScheduleOptions,
) => Effect.Effect<GenericId<"_scheduled_functions">, Schema.SchemaError, Scheduler>;

/**
 * Cancel a scheduled function. A pending one never runs; an action already
 * running finishes, but can't schedule more. Fails the call if it already
 * completed.
 *
 * **Example:** Schedule a reminder, then cancel it
 * ```typescript
 * const reminder = yield* Convex.schedule(Remind, { id }, { after: "1 hour" });
 * yield* Convex.cancel(reminder);
 * ```
 */
export const cancel = (
  id: GenericId<"_scheduled_functions">,
): Effect.Effect<void, never, Scheduler> =>
  Scheduler.use((scheduler) => Effect.promise(() => scheduler.cancel(id)));

/**
 * Sign a JWT as this deployment, in a mutation. Its issuer is the
 * deployment, which other services verify against its JWKS. Convex requires
 * an `aud` claim naming the service that verifies it, and a lifetime of at
 * most an hour.
 *
 * **Example:** A token for another service
 * ```typescript
 * const token = yield* Convex.signJwt({
 *   claims: { sub: userId, aud: "billing" },
 *   expiresInSeconds: 300,
 * });
 * ```
 */
export const signJwt = (options: SignJwtOptions): Effect.Effect<string, never, MutationAuth> =>
  MutationAuth.use((auth) => Effect.promise(() => auth.signJwt(options)));

/**
 * The caller's identity, from the JWT its client sent, or `None` for an
 * anonymous call. Convex checks the token against the deployment's auth
 * providers before the function runs.
 *
 * **Example:** Require a signed-in caller
 * ```typescript
 * const user = yield* Convex.identity;
 * if (Option.isNone(user)) return yield* new NotSignedIn();
 * ```
 */
export const identity: Effect.Effect<Option.Option<UserIdentity>, never, Auth> = Effect.gen(
  function* () {
    const auth = yield* Auth;
    return Option.fromNullishOr(yield* Effect.promise(() => auth.getUserIdentity()));
  },
);
