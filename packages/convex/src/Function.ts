import type { RuntimeContext } from "alchemy/RuntimeContext";
import type {
  Auth as ConvexAuth,
  FunctionReference,
  FunctionReturnType,
  GenericActionCtx,
  GenericDatabaseReader,
  GenericDatabaseWriter,
  GenericDataModel,
  GenericMutationCtx,
  GenericQueryCtx,
  OptionalRestArgs,
  Scheduler as ConvexScheduler,
  UserIdentity,
} from "convex/server";
import { getFunctionAddress, makeFunctionReference } from "convex/server";
import type { GenericId, Value } from "convex/values";
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import { requireListed } from "./internal/server/lists.ts";

/** A schema Convex functions use: no services needed to encode or decode it. */
export type Codec = Schema.Codec<any, any, never, never>;

export type FunctionKind = "query" | "mutation" | "action";

/** The original Convex query context for this invocation. Its database is read-only. */
export class QueryCtx extends Context.Service<QueryCtx, GenericQueryCtx<GenericDataModel>>()(
  "Convex.QueryCtx",
) {}

/** The original Convex mutation context. Use a Table's methods for schema-checked writes. */
export class MutationCtx extends Context.Service<
  MutationCtx,
  GenericMutationCtx<GenericDataModel>
>()("Convex.MutationCtx") {}

/** The original Convex action context, also available in Node.js and HTTP actions. */
export class ActionCtx extends Context.Service<ActionCtx, GenericActionCtx<GenericDataModel>>()(
  "Convex.ActionCtx",
) {}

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
 * Runs a query by its reference, in the transaction of the caller. Every
 * kind of function has it. See {@link callQuery}.
 */
export class QueryRunner extends Context.Service<QueryRunner, GenericActionCtx<any>["runQuery"]>()(
  "Convex.QueryRunner",
) {}

/**
 * Runs a mutation by its reference. A mutation and an action have it. See
 * {@link callMutation}.
 */
export class MutationRunner extends Context.Service<
  MutationRunner,
  GenericActionCtx<any>["runMutation"]
>()("Convex.MutationRunner") {}

/**
 * What each kind of function may use. A query only reads; a mutation reads,
 * writes and schedules, all in one transaction; an action calls other
 * functions, schedules, and calls the clients of Alchemy bindings, which is
 * what `RuntimeContext` stands for. A handler that asks for more doesn't
 * type-check.
 */
export type ServicesOf<Kind extends FunctionKind> = Kind extends "query"
  ? QueryCtx | Reader | Auth | QueryRunner
  : Kind extends "mutation"
    ? MutationCtx | Reader | Writer | Scheduler | Auth | QueryRunner | MutationRunner
    : ActionCtx | Runner | Scheduler | Auth | RuntimeContext | QueryRunner | MutationRunner;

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

/**
 * A handler that runs in Convex's Node.js runtime. Every function whose path
 * has the same prefix, such as `print:`, must run there too.
 */
export interface NodeHandler<H> {
  /**
   * Pass `import.meta.url`. The bundle for the default runtime leaves this
   * file out, so it can export only Layers.
   */
  readonly main: string;
  readonly runtime: "node";
  readonly handler: H;
}

/** @internal */
export const isNodeHandler = (service: unknown): service is NodeHandler<any> =>
  Predicate.hasProperty(service, "handler");

/** What a declaration's Layer provides. Convex runs only actions in Node.js. */
export type Implementation<
  Kind extends FunctionKind,
  Args extends Codec,
  Returns extends Codec | undefined,
  Error extends Codec | undefined,
> =
  | Handler<Kind, Args, Returns, Error>
  | (Kind extends "action" ? NodeHandler<Handler<Kind, Args, Returns, Error>> : never);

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
}

export interface FunctionSpec<
  Args extends Codec,
  Returns extends Codec | undefined,
  Error extends Codec | undefined,
  Internal extends boolean,
> {
  /** The arguments, as an object schema such as `Schema.Struct`. Omit it for a function that takes none. */
  readonly args?: Args;
  /** What the function returns. Omit it for a function that returns nothing. */
  readonly returns?: Returns;
  /** What the function fails with. Callers get the decoded value as a typed failure. */
  readonly error?: Error;
  /**
   * Only other functions may call it: not a browser, a Worker or a Lambda.
   * @default false
   */
  readonly internal?: Internal;
}

/** The value a function returns. */
export type Success<F extends FunctionDeclaration> = ValueOf<F["returns"]>;
/** The typed failure a function fails with. */
export type Failure<F extends FunctionDeclaration> = FailureOf<F["error"]>;
/** The arguments a function takes. */
export type Args<F extends FunctionDeclaration> = F["args"]["Type"];
/** The arguments of a call: none when every argument of the function is optional. */
export type CallArgs<F extends FunctionDeclaration> =
  {} extends Args<F> ? [args?: Args<F>] : [args: Args<F>];

/** The called function threw. Its `ConvexError` data, if any, decodes to the typed failure. */
class CallRejected extends Data.TaggedError("CallRejected")<{ readonly cause: unknown }> {}

const referenceTo = (fn: FunctionDeclaration) => makeFunctionReference<FunctionKind>(fn.path);

/** Convex's own reference to a declared function, with the types that Convex sends. */
export type ReferenceTo<F extends FunctionDeclaration> = FunctionReference<
  F["kind"],
  F["internal"] extends true ? "internal" : "public",
  F["args"]["Encoded"],
  F["returns"] extends Codec ? F["returns"]["Encoded"] : null
>;

/**
 * Convex's own reference to a declared function, as `internal.users.create`
 * is in an app with generated code. Give it to a library that calls your
 * function. In a handler, use {@link run} or {@link schedule}.
 *
 * **Example:** Convex Auth creates the user with a function of the app
 * ```typescript
 * setupUsernamePassword(auth, options).attachUserCallbacks({
 *   createUser: Convex.reference(CreateUser),
 * });
 * ```
 */
export const reference = <F extends FunctionDeclaration>(fn: F) =>
  // Convex names an internal function the same way: the visibility is only a type.
  makeFunctionReference(fn.path) as FunctionReference<any, any> as ReferenceTo<F>;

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
 * The answer of a call of `fn`: its decoded result, or its typed failure from
 * the data of a thrown `ConvexError`. Any other throw is a defect.
 * @internal
 */
export const answerOf = <F extends FunctionDeclaration>(
  fn: F,
  call: () => Promise<unknown>,
): Effect.Effect<Success<F>, Failure<F>> =>
  Effect.tryPromise({ try: call, catch: (cause) => new CallRejected({ cause }) }).pipe(
    Effect.catchTag("CallRejected", ({ cause }) =>
      Option.match(convexErrorData(cause), {
        onNone: () => Effect.die(cause),
        onSome: (data) => decodeFailure(fn, data, cause),
      }),
    ),
    Effect.flatMap((value) => decodeSuccess(fn, value)),
  );

/**
 * The service that runs a function of `Kind`. A query has the one for a
 * query, a mutation also the one for a mutation, and an action all three.
 */
export type RunnerOf<Kind extends FunctionKind> = Kind extends "query"
  ? QueryRunner
  : Kind extends "mutation"
    ? MutationRunner
    : Runner;

/**
 * Call `fn` at `reference` with the runner of its kind.
 * @internal
 */
// The declaration's kind selects the runner. The generic body can only infer
// the union of the requirements of all three branches.
export const runAt = Effect.fn(function* <F extends FunctionDeclaration>(
  fn: F,
  reference: FunctionReference<any, any>,
  args: Args<F>,
) {
  const encoded = yield* encodeArgs(fn, args);
  switch (fn.kind) {
    case "query": {
      const runQuery = yield* QueryRunner;
      return yield* answerOf(fn, () => runQuery(reference, encoded));
    }
    case "mutation": {
      const runMutation = yield* MutationRunner;
      return yield* answerOf(fn, () => runMutation(reference, encoded));
    }
    case "action": {
      const runner = yield* Runner;
      return yield* answerOf(fn, () => runner.runAction(reference, encoded));
    }
  }
}) as <F extends FunctionDeclaration>(
  fn: F,
  reference: FunctionReference<any, any>,
  args: Args<F>,
) => Effect.Effect<Success<F>, Failure<F> | Schema.SchemaError, RunnerOf<F["kind"]>>;

/**
 * Call a function of the app, typed by its declaration. A query can call a
 * query, a mutation also a mutation, and an action all three, as in Convex.
 * A call from a query or a mutation is a part of its transaction. From an
 * action, each call is its own transaction.
 *
 * Inside a query or a mutation, shared code is cheaper as an Effect that
 * both handlers yield. Call a function there when you need its own
 * transaction step, such as a mutation whose failure you catch.
 *
 * **Example:** Read, then write, from an action
 * ```typescript
 * const messages = yield* Convex.run(ListMessages, { channel: "general" });
 * yield* Convex.run(AddMessage, { channel: "general", body: "summary" });
 * ```
 */
export const run = <F extends FunctionDeclaration>(fn: F, ...args: CallArgs<F>) =>
  Effect.andThen(requireListed("functions", fn.path), runAt(fn, referenceTo(fn), args[0] ?? {}));

/** A reference to a function of a component starts with the mount name. */
const requireMounted = (reference: FunctionReference<any, any>) =>
  Effect.suspend(() => {
    const path = getFunctionAddress(reference).reference;
    const component = path?.match(/^_reference\/childComponent\/([^/]+)/)?.[1];
    return component === undefined ? Effect.void : requireListed("components", component);
  });

/**
 * Call a query by its reference, such as a function of a component. The
 * arguments and the result are Convex values: no Effect schema encodes or
 * decodes them. A call that throws is a defect.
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
  Effect.andThen(
    requireMounted(reference),
    QueryRunner.use((runQuery) => Effect.promise(() => runQuery(reference, ...args))),
  );

/**
 * Call a mutation by its reference, from a mutation or an action. See
 * {@link callQuery}.
 */
export const callMutation = <
  Reference extends FunctionReference<"mutation", "public" | "internal">,
>(
  reference: Reference,
  ...args: OptionalRestArgs<Reference>
): Effect.Effect<FunctionReturnType<Reference>, never, MutationRunner> =>
  Effect.andThen(
    requireMounted(reference),
    MutationRunner.use((runMutation) => Effect.promise(() => runMutation(reference, ...args))),
  );

/** Call an action by its reference, from an action. See {@link callQuery}. */
export const callAction = <Reference extends FunctionReference<"action", "public" | "internal">>(
  reference: Reference,
  ...args: OptionalRestArgs<Reference>
): Effect.Effect<FunctionReturnType<Reference>, never, Runner> =>
  Effect.andThen(
    requireMounted(reference),
    Runner.use((runner) =>
      Effect.promise(
        () => runner.runAction(reference, args[0] ?? {}) as Promise<FunctionReturnType<Reference>>,
      ),
    ),
  );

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
  args: Args<F> = {},
  options: ScheduleOptions = {},
) {
  yield* requireListed("functions", fn.path);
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
  ...args: [...CallArgs<F>, options?: ScheduleOptions]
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
