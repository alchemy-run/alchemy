/**
 * The Effect RPC middleware an `AI.Tool` or an `AI.Model` lists, and how a
 * session's calls run through it.
 *
 * @module
 */
import * as RequestContext from "alchemy/RequestContext";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Headers from "effect/http/Headers";
import * as Option from "effect/Option";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcMessage from "effect/rpc/RpcMessage";
import type * as RpcMiddleware from "effect/rpc/RpcMiddleware";
import * as Schema from "effect/Schema";
import { HarnessError } from "./Harness.ts";

/**
 * The middleware a tool or a model lists, run in list order: the first
 * entry is the outermost and runs first, and what it provides reaches every
 * later entry and the handler.
 */
export type List = ReadonlyArray<RpcMiddleware.AnyService>;

/** The services a list of middleware provides to what it guards. */
export type Provides<Ms> = Ms extends List
  ? number extends Ms["length"]
    ? never
    : Ms[number] extends infer M
      ? M extends RpcMiddleware.AnyService
        ? RpcMiddleware.Provides<M["Identifier"]>
        : never
      : never
  : never;

/**
 * The middleware among `Ms` that checks something, and so needs a Layer
 * where the process runs. One that provides request context only says who
 * is calling: what the session acts as answers it.
 */
export type Checks<Ms> = Ms extends List
  ? number extends Ms["length"]
    ? never
    : Ms[number] extends infer M
      ? M extends RpcMiddleware.AnyService
        ? [RpcMiddleware.Provides<M["Identifier"]>] extends [never]
          ? M["Identifier"]
          : never
        : never
      : never
  : never;

/** What a session acts as, as it is stored. */
export type Stored = RequestContext.Json;

type MiddlewareFn = <R>(
  effect: Effect.Effect<unknown, unknown, R>,
  options: {
    readonly client: Rpc.ServerClient;
    readonly requestId: RpcMessage.RequestId;
    readonly rpc: Rpc.AnyWithProps;
    readonly payload: unknown;
    readonly headers: Headers.Headers;
  },
) => Effect.Effect<unknown, unknown, R>;

/** The Rpc a call of `name` is to its middleware, made once per name. */
const rpcs = new Map<string, Rpc.AnyWithProps>();
const rpcOf = (name: string): Rpc.AnyWithProps => {
  let rpc = rpcs.get(name);
  if (rpc === undefined) {
    rpc = Rpc.make(name) as unknown as Rpc.AnyWithProps;
    rpcs.set(name, rpc);
  }
  return rpc;
};

/**
 * Whether a session must be started as someone for calls through these
 * middleware: some entry has no Layer here, so what the session acts as
 * answers it.
 *
 * @internal
 */
export const needsAs = (middleware: List | undefined, context: Context.Context<never>): boolean =>
  (middleware ?? []).some((service) => context.pipe(Context.getOption(service), Option.isNone));

/**
 * Whether a stored identity names someone, and has every key in `keys`. A
 * session can be older than what its process or its tools need now.
 *
 * @internal
 */
export const identified = (as: Stored | undefined, keys: ReadonlyArray<string> = []): boolean =>
  as !== undefined && Object.keys(as).length > 0 && keys.every((key) => Object.hasOwn(as, key));

/**
 * Run `effect` with the request context a session was started with, decoded
 * from how it was stored, in its fiber: what a middleware with no Layer here
 * would have provided.
 *
 * @internal
 */
export const asSession =
  (as: Stored | undefined) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    Effect.flatMap(
      RequestContext.restore(as ?? {}).pipe(
        Effect.catchTag("RequestContextError", (error) =>
          Effect.die(
            new HarnessError({
              message: `What this session acts as can no longer be read: ${error.message}`,
              cause: error,
            }),
          ),
        ),
      ),
      (restored) => Effect.provideContext(effect, restored),
    );

/**
 * Run one call through a list of middleware, in list order, as Effect RPC's
 * server does. An entry with a Layer in `context` runs it; one without is
 * answered by what the session acts as (`as`), decoded back into the
 * request context it was started with.
 *
 * @internal
 */
export const around =
  (
    middleware: List | undefined,
    context: Context.Context<never>,
    call: { readonly name: string; readonly payload?: unknown; readonly as: Stored | undefined },
  ) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, unknown, R> => {
    const list = middleware ?? [];
    if (list.length === 0) return effect;
    const options = {
      client: new Rpc.ServerClient(0),
      requestId: RpcMessage.RequestId(0),
      rpc: rpcOf(call.name),
      payload: call.payload,
      headers: Headers.empty,
    };
    // A session from before the middleware was added has nothing to answer it with.
    const answered: <B, E2, R2>(call: Effect.Effect<B, E2, R2>) => Effect.Effect<B, unknown, R2> =
      !identified(call.as)
        ? () =>
            Effect.fail(
              new HarnessError({
                message: `${call.name} needs a session that acts as someone, and this one was started without \`as\`.`,
              }),
            )
        : asSession(call.as);
    // The last entry wraps first, so the first entry runs outermost.
    let handler: Effect.Effect<unknown, unknown, R> = effect;
    for (const service of [...list].reverse()) {
      const run = context.pipe(Context.getOption(service), Option.getOrUndefined) as
        | MiddlewareFn
        | undefined;
      handler = run === undefined ? answered(handler) : run(handler, options);
    }
    return handler as Effect.Effect<A, unknown, R>;
  };

/**
 * One schema for a tool's own failure and every failure of its
 * middleware, so a refusal reaches the model with its `_tag`.
 *
 * @internal
 */
export const failureWith = (
  failure: Schema.Top | undefined,
  middleware: List | undefined,
): Schema.Top | undefined => {
  const members = new Set<Schema.Top>();
  const add = (schema: Schema.Top | undefined): void => {
    if (schema === undefined) return;
    const union = schema as Schema.Top & { readonly members?: ReadonlyArray<Schema.Top> };
    if (union.members !== undefined && schema.ast._tag === "Union") union.members.forEach(add);
    else if (schema.ast._tag !== "Never") members.add(schema);
  };
  add(failure);
  for (const service of middleware ?? []) add((service as unknown as { error: Schema.Top }).error);
  const list = [...members];
  return list.length === 0 ? failure : list.length === 1 ? list[0] : Schema.Union(list);
};
