/**
 * The client is generic over every declaration, whose failure type is
 * whatever its error schema says: `ClientShape` types the error channels.
 * @effect-diagnostics anyUnknownInErrorContext:off
 */

import { ConvexClient as ConvexWebSocketClient, ConvexHttpClient } from "convex/browser";
import { type FunctionReference, makeFunctionReference } from "convex/server";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import type * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import type { ConvexFunctionError } from "./Errors.ts";
import {
  type Args,
  decodeSuccess,
  encodeArgs,
  type Failure,
  type FunctionDeclaration,
  type FunctionKind,
  type Success,
} from "./Function.ts";
import { call, rejected, type Send } from "./internal/call.ts";

/** A public function a client may call. */
export type Callable<Kind extends FunctionKind> = FunctionDeclaration<
  Kind,
  string,
  any,
  any,
  any,
  false,
  any
>;

/** What a call can fail with besides the function's own errors. */
export type CallError = ConvexFunctionError | Schema.SchemaError;

/**
 * Calls a deployment's public functions, typed by their declarations. Use it
 * in a browser, a Node.js server or a script; from an Alchemy Worker or
 * Lambda, `Convex.RunQuery` and its siblings bind the deployment for you.
 */
export interface ClientShape {
  readonly query: <F extends Callable<"query">>(
    fn: F,
    args: Args<F>,
  ) => Effect.Effect<Success<F>, Failure<F> | CallError>;
  readonly mutation: <F extends Callable<"mutation">>(
    fn: F,
    args: Args<F>,
  ) => Effect.Effect<Success<F>, Failure<F> | CallError>;
  readonly action: <F extends Callable<"action">>(
    fn: F,
    args: Args<F>,
  ) => Effect.Effect<Success<F>, Failure<F> | CallError>;
}

/** A Convex client typed by declarations. See {@link ClientHttp} and {@link ClientWebSocket}. */
export class Client extends Context.Service<Client, ClientShape>()("Convex.Client") {}

/**
 * Live query results: a new value whenever what the query read changes.
 * Only {@link ClientWebSocket} provides it.
 */
export interface SubscriptionsShape {
  readonly subscribe: <F extends Callable<"query">>(
    fn: F,
    args: Args<F>,
  ) => Stream.Stream<Success<F>, Failure<F> | CallError>;
}

export class Subscriptions extends Context.Service<Subscriptions, SubscriptionsShape>()(
  "Convex.Subscriptions",
) {}

const makeClient = (send: { query: Send; mutation: Send; action: Send }): ClientShape =>
  ({
    query: call(send.query),
    mutation: call(send.mutation),
    action: call(send.action),
  }) as ClientShape;

/** What a {@link ClientTest} calls: `convex-test`'s `convexTest(...)`, or `t.withIdentity(...)`. */
export interface TestBackend {
  query(reference: FunctionReference<"query">, args: Record<string, unknown>): Promise<unknown>;
  mutation(
    reference: FunctionReference<"mutation">,
    args: Record<string, unknown>,
  ): Promise<unknown>;
  action(reference: FunctionReference<"action">, args: Record<string, unknown>): Promise<unknown>;
}

/**
 * A {@link Client} over `convex-test`'s in-memory backend, so a test calls
 * functions by their declarations with no deployment.
 *
 * ### Testing Functions
 * **Example:** Call a mutation, then a query, in memory
 * ```typescript
 * import { convexTest } from "convex-test";
 * import schema from "../convex/schema.ts";
 *
 * const t = convexTest(schema, import.meta.glob("../convex/**\/*.ts"));
 * const program = Effect.gen(function* () {
 *   const convex = yield* Convex.Client;
 *   yield* convex.mutation(AddMessage, { channel: "general", body: "hi" });
 *   return yield* convex.query(ListMessages, { channel: "general" });
 * });
 * program.pipe(Effect.provide(Convex.ClientTest(t)));
 * ```
 *
 * @layer
 * @provides Convex.Client
 * @peer convex-test
 * @product Functions
 */
export const ClientTest = (backend: TestBackend) =>
  Layer.succeed(
    Client,
    makeClient({
      query: (reference, args) => backend.query(reference, args),
      mutation: (reference, args) => backend.mutation(reference, args),
      action: (reference, args) => backend.action(reference, args),
    }),
  );

/**
 * A {@link Client} over HTTP: one request per call, no subscriptions.
 *
 * ### Calling Functions
 * **Example:** From a script
 * ```typescript
 * const program = Effect.gen(function* () {
 *   const convex = yield* Convex.Client;
 *   const messages = yield* convex.query(ListMessages, { channel: "general" });
 * });
 * program.pipe(Effect.provide(Convex.ClientHttp(process.env.CONVEX_URL!)));
 * ```
 *
 * @layer
 * @provides Convex.Client
 * @product Functions
 */
export const ClientHttp = (url: string, options?: { readonly authToken?: string }) =>
  Layer.sync(Client, () => {
    const http = new ConvexHttpClient(url);
    if (options?.authToken !== undefined) http.setAuth(options.authToken);
    return makeClient({
      query: (reference, args) => http.query(reference, args),
      mutation: (reference, args) => http.mutation(reference, args),
      action: (reference, args) => http.action(reference, args),
    });
  });

/**
 * A {@link Client} and {@link Subscriptions} over one WebSocket, closed when
 * the Layer's scope closes.
 *
 * ### Subscribing to a Query
 * **Example:** Log each new result
 * ```typescript
 * const program = Effect.gen(function* () {
 *   const live = yield* Convex.Subscriptions;
 *   yield* live.subscribe(ListMessages, { channel: "general" }).pipe(
 *     Stream.runForEach((messages) => Effect.log(messages.length)),
 *   );
 * });
 * program.pipe(Effect.provide(Convex.ClientWebSocket(url)));
 * ```
 *
 * @layer
 * @provides Convex.Client
 * @provides Convex.Subscriptions
 * @product Functions
 */
export const ClientWebSocket = (url: string) =>
  Layer.effectContext(
    Effect.gen(function* () {
      const socket = yield* Effect.acquireRelease(
        Effect.sync(() => new ConvexWebSocketClient(url)),
        (client) => Effect.promise(() => client.close()),
      );
      const client = makeClient({
        query: (reference, args) => socket.query(reference, args),
        mutation: (reference, args) => socket.mutation(reference, args),
        action: (reference, args) => socket.action(reference, args),
      });
      const subscribe = (fn: FunctionDeclaration, args: unknown) =>
        Stream.unwrap(
          Effect.map(encodeArgs(fn, args), (encoded) =>
            Stream.callback<unknown, unknown>((queue) =>
              Effect.acquireRelease(
                Effect.sync(() =>
                  socket.onUpdate(
                    makeFunctionReference<"query">(fn.path),
                    encoded,
                    (value) => void Queue.offerUnsafe(queue, value),
                    (error) => void Queue.failCauseUnsafe(queue, Cause.fail(error)),
                  ),
                ),
                (unsubscribe) => Effect.sync(() => unsubscribe()),
              ),
            ).pipe(
              Stream.catch((cause) => Stream.fromEffect(rejected(fn, cause))),
              Stream.mapEffect((value) => decodeSuccess(fn, value)),
            ),
          ),
        );
      return Context.make(Client, client).pipe(
        Context.add(Subscriptions, { subscribe } as SubscriptionsShape),
      );
    }),
  );
