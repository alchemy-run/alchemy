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
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import type * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { ConvexFunctionError } from "./Errors.ts";
import {
  type Args,
  convexErrorData,
  decodeFailure,
  decodeSuccess,
  encodeArgs,
  type Failure,
  type FunctionDeclaration,
  type FunctionKind,
  type Success,
} from "./Function.ts";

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

type Send = (reference: FunctionReference<any>, args: Record<string, unknown>) => Promise<unknown>;

/** A thrown error as the call's typed failure, or a `ConvexFunctionError`. */
const rejected = (fn: FunctionDeclaration, cause: unknown) =>
  Option.match(convexErrorData(cause), {
    onNone: () =>
      Effect.fail(
        new ConvexFunctionError({
          path: fn.path,
          message: String((cause as Error)?.message ?? cause),
        }),
      ),
    onSome: (data) =>
      decodeFailure(fn, data, cause).pipe(
        Effect.catchDefect(() =>
          Effect.fail(
            new ConvexFunctionError({ path: fn.path, message: "undeclared failure", data }),
          ),
        ),
      ),
  });

const call = (send: Send) =>
  Effect.fn(function* (fn: FunctionDeclaration, args: unknown) {
    const encoded = yield* encodeArgs(fn, args);
    // Settle here: what a rejection means depends on the declaration.
    const settled = yield* Effect.promise(() =>
      send(makeFunctionReference(fn.path), encoded).then(
        (value) => ({ _tag: "Resolved" as const, value }),
        (cause: unknown) => ({ _tag: "Rejected" as const, cause }),
      ),
    );
    if (settled._tag === "Rejected") return yield* rejected(fn, settled.cause);
    return yield* decodeSuccess(fn, settled.value);
  });

const makeClient = (send: { query: Send; mutation: Send; action: Send }): ClientShape =>
  ({
    query: call(send.query),
    mutation: call(send.mutation),
    action: call(send.action),
  }) as ClientShape;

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
