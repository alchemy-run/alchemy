import type { RuntimeContext } from "alchemy/RuntimeContext";
import type {
  Auth as ConvexAuth,
  FunctionReference,
  FunctionReturnType,
  GenericActionCtx,
  GenericDatabaseReader,
  GenericDatabaseWriter,
  OptionalRestArgs,
  Scheduler as ConvexScheduler,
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

/** What an action uses to call other functions. See {@link run}. */
export interface RunnerShape {
  readonly runQuery: (reference: FunctionReference<"query", any>, args: any) => Promise<unknown>;
  readonly runMutation: (
    reference: FunctionReference<"mutation", any>,
    args: any,
  ) => Promise<unknown>;
  readonly runAction: (reference: FunctionReference<"action", any>, args: any) => Promise<unknown>;
}

/** Calls other functions from an action. See {@link run}. */
export class Runner extends Context.Service<Runner, RunnerShape>()("Convex.Runner") {}

/**
 * Exploration: runs a query by its reference, in the transaction of the
 * caller. Every kind of function has it. See {@link callQuery}.
 */
export class QueryRunner extends Context.Service<QueryRunner, GenericActionCtx<any>["runQuery"]>()(
  "Convex.QueryRunner",
) {}

/**
 * Exploration: runs a mutation by its reference. A mutation and an action
 * have it. See {@link callMutation}.
 */
export class MutationRunner extends Context.Service<
  MutationRunner,
  GenericActionCtx<any>["runMutation"]
>()("Convex.MutationRunner") {}

/** Exploration: runs an action by its reference. An action has it. See {@link callAction}. */
export class ActionRunner extends Context.Service<
  ActionRunner,
  GenericActionCtx<any>["runAction"]
>()("Convex.ActionRunner") {}

/**
 * What each kind of function may use. A query only reads; a mutation reads,
 * writes and schedules, all in one transaction; an action calls other
 * functions, schedules, and calls the clients of Alchemy bindings, which is
 * what `RuntimeContext` stands for. A handler that asks for more doesn't
 * type-check.
 */
export type ServicesOf<Kind extends FunctionKind> = Kind extends "query"
  ? Reader | Auth | QueryRunner
  : Kind extends "mutation"
    ? Reader | Writer | Scheduler | Auth | QueryRunner | MutationRunner
    : Runner | Scheduler | Auth | RuntimeContext | QueryRunner | MutationRunner | ActionRunner;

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
> = (
  args: Args["Type"],
) => Effect.Effect<ValueOf<Returns>, FailureOf<Error> | Schema.SchemaError, ServicesOf<Kind>>;

/** What a declaration says about its function: kind, path and schemas. */
export interface FunctionDeclaration<
  Kind extends FunctionKind = FunctionKind,
  Path extends string = string,
  Args extends Codec = Codec,
  Returns extends Codec | undefined = Codec | undefined,
  Error extends Codec | undefined = Codec | undefined,
  Internal extends boolean = boolean,
> {
  readonly kind: Kind;
  /** Where Convex serves it: `<file>:<export>`, such as `messages:list`. */
  readonly path: Path;
  readonly args: Args;
  readonly returns: Returns;
  readonly error: Error;
  /** An internal function can only be called by other functions. */
  readonly internal: Internal;
  /** Exploration: the module that Alchemy generates for it runs in Node.js. */
  readonly node: boolean;
}

export interface FunctionSpec<
  Args extends Codec,
  Returns extends Codec | undefined,
  Error extends Codec | undefined,
  Internal extends boolean,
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
   * Exploration: run the action in Node.js. It only has an effect on a
   * module that Alchemy generates: there it stands for the `"use node"`
   * line of a hand-written file in `convex/`.
   * @default false
   */
  readonly node?: boolean;
}

/** The value a function returns. */
export type Success<F extends FunctionDeclaration> = ValueOf<F["returns"]>;
/** The typed failure a function fails with. */
export type Failure<F extends FunctionDeclaration> = FailureOf<F["error"]>;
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
  fn.error === undefined
    ? Effect.die(cause)
    : Schema.decodeUnknownEffect(fn.error)(data).pipe(
        Effect.matchEffect({
          onFailure: () => Effect.die(cause),
          onSuccess: (failure) => Effect.fail(failure as Failure<F>),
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
 * Call a query, mutation or action from an action, typed by its declaration.
 * Each call is its own transaction.
 *
 * **Example:** Read, then write, from an action
 * ```typescript
 * const messages = yield* Convex.run(ListMessages, { channel: "general" });
 * yield* Convex.run(AddMessage, { channel: "general", body: "summary" });
 * ```
 */
export const run = Effect.fn(function* <F extends FunctionDeclaration>(fn: F, args: Args<F>) {
  const runner = yield* Runner;
  const encoded = yield* encodeArgs(fn, args);
  const reference = referenceTo(fn);
  const value = yield* Effect.tryPromise({
    try: () =>
      fn.kind === "query"
        ? runner.runQuery(reference as FunctionReference<"query">, encoded)
        : fn.kind === "mutation"
          ? runner.runMutation(reference as FunctionReference<"mutation">, encoded)
          : runner.runAction(reference as FunctionReference<"action">, encoded),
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
) => Effect.Effect<Success<F>, Failure<F> | Schema.SchemaError, Runner>;

/**
 * Exploration: call a query by its reference, such as a function of a
 * component. The arguments and the result are Convex values: no Effect
 * schema encodes or decodes them. A call that throws is a defect.
 *
 * **Example:** Read from a component
 * ```typescript
 * const count = yield* Convex.callQuery(Counter.api.public.count, { name: "hits" });
 * ```
 */
export const callQuery = <Reference extends FunctionReference<"query", "public" | "internal">>(
  reference: Reference,
  ...args: OptionalRestArgs<Reference>
): Effect.Effect<FunctionReturnType<Reference>, never, QueryRunner> =>
  QueryRunner.use((runQuery) => Effect.promise(() => runQuery(reference, ...args)));

/**
 * Exploration: call a mutation by its reference, from a mutation or an
 * action. See {@link callQuery}.
 */
export const callMutation = <
  Reference extends FunctionReference<"mutation", "public" | "internal">,
>(
  reference: Reference,
  ...args: OptionalRestArgs<Reference>
): Effect.Effect<FunctionReturnType<Reference>, never, MutationRunner> =>
  MutationRunner.use((runMutation) => Effect.promise(() => runMutation(reference, ...args)));

/** Exploration: call an action by its reference, from an action. See {@link callQuery}. */
export const callAction = <Reference extends FunctionReference<"action", "public" | "internal">>(
  reference: Reference,
  ...args: OptionalRestArgs<Reference>
): Effect.Effect<FunctionReturnType<Reference>, never, ActionRunner> =>
  ActionRunner.use((runAction) => Effect.promise(() => runAction(reference, ...args)));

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
