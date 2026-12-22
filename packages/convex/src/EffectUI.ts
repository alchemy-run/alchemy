/**
 * The functions of a server in an Effect UI app: a query is a live
 * `Query.StreamService`, and a mutation or an action is a `Command.Service`.
 * They take a function from {@link api}, so the page needs only the type of
 * the server, and none of its code.
 *
 * **Example:** Declare them once
 * ```typescript
 * import { api as apiOf } from "@alchemy.run/convex/Api";
 * import * as ConvexUI from "@alchemy.run/convex/EffectUI";
 * import type { Backend } from "../src/Backend.ts";
 *
 * const api = apiOf<typeof Backend>();
 *
 * export class Messages extends ConvexUI.Query<Messages>()(api.messages.list) {}
 * export class AddMessage extends ConvexUI.Mutation<AddMessage>()(api.messages.add) {}
 *
 * export const BackendLive = Layer.mergeAll(Messages.layer, AddMessage.layer).pipe(
 *   Layer.provide(ConvexUI.layer(import.meta.env.VITE_CONVEX_URL)),
 * );
 * ```
 *
 * **Example:** Use them in a component
 * ```typescript
 * queries: { messages: { query: Messages, args: () => ({ channel: "general" }) } },
 *
 * // In `update`. The error is the one that `messages:add` declares, or a ConvexFunctionError.
 * $.run(AddMessage.make({ channel: "general", body }).pipe(
 *   Command.match({
 *     onSuccess: () => Message.Added(),
 *     onFailure: (error) => Message.Failed({ reason: error._tag }),
 *   }),
 * ));
 *
 * // In `view`
 * AsyncResult.match(h.queries.messages, { onInitial, onFailure, onSuccess });
 * ```
 */
import { ConvexClient, type ConvexClientOptions } from "convex/browser";
import {
  type FunctionArgs,
  type FunctionReference,
  type FunctionReturnType,
  getFunctionName,
} from "convex/server";
import { convexToJson, type JSONValue, jsonToConvex, type Value } from "convex/values";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";
import * as Stream from "effect/Stream";
import * as Command from "effect/ui/Command";
import * as UiQuery from "effect/ui/Query";
import type { FunctionError, FunctionPath } from "./Api.ts";
import { ConvexFunctionError } from "./Errors.ts";
import { type CallError, callError } from "./internal/clientError.ts";

/**
 * Convex's own browser client, which the queries and commands share. Yield it
 * for what it can do besides calls, such as `client.setAuth(...)`.
 */
export class Client extends Context.Service<Client, ConvexClient>()("Convex.Client") {}

/** Connect to the deployment at `url`, and close the connection with the Layer's scope. */
export const layer = (url: string, options?: ConvexClientOptions) =>
  Layer.effect(
    Client,
    Effect.acquireRelease(
      Effect.sync(() => new ConvexClient(url, options)),
      (client) => Effect.promise(() => client.close()),
    ),
  );

/** A value as Convex sends it. The types come from `api`, so nothing is checked here. */
const value = <A>() =>
  Schema.Json.pipe(
    Schema.decodeTo(
      Schema.declare((_: unknown): _ is A => true),
      SchemaTransformation.transform<A, Schema.Json>({
        decode: (json) => jsonToConvex(json as JSONValue) as A,
        encode: (decoded) => convexToJson(decoded as Value),
      }),
    ),
  );

/** Every other way that a call can fail. */
const unexpected = Schema.TaggedStruct("ConvexFunctionError", {
  path: Schema.String,
  message: Schema.String,
}).pipe(
  Schema.decodeTo(
    Schema.instanceOf(ConvexFunctionError),
    SchemaTransformation.transform({
      decode: ({ path, message }) => new ConvexFunctionError({ path, message }),
      encode: ({ path, message }) => ({ _tag: "ConvexFunctionError" as const, path, message }),
    }),
  ),
);

const nameOf = <Reference extends FunctionReference<any>>(reference: Reference) =>
  getFunctionName(reference) as FunctionPath<Reference>;

const schemas = <Reference extends FunctionReference<any>>() => ({
  success: value<FunctionReturnType<Reference>>(),
  error: Schema.Union([unexpected, value<FunctionError<Reference>>()]),
});

/** What {@link Query} takes besides the function: how the entry is cached. */
export type QueryOptions = Pick<
  Parameters<ReturnType<typeof UiQuery.StreamService>>[1],
  "idleTimeToLive" | "persist"
>;

/**
 * A live query. Every component that watches it with the same arguments
 * shares one subscription, and gets each new result.
 */
export const Query =
  <Self>() =>
  <Reference extends FunctionReference<"query">>(reference: Reference, options?: QueryOptions) => {
    const name = nameOf(reference);
    const Base = UiQuery.StreamService<Self>()(name, {
      ...options,
      ...schemas<Reference>(),
      args: value<FunctionArgs<Reference>>(),
    });
    return Object.assign(Base, {
      layer: Base.toLayer(
        Effect.map(
          Client,
          (client) => (args) =>
            Stream.callback<FunctionReturnType<Reference>, CallError<Reference>>((queue) =>
              Effect.acquireRelease(
                Effect.sync(() =>
                  client.onUpdate(
                    reference,
                    args,
                    (result) => Queue.offerUnsafe(queue, result),
                    (cause) =>
                      Queue.failCauseUnsafe(queue, Cause.fail(callError<Reference>(name, cause))),
                  ),
                ),
                (unsubscribe) => Effect.sync(() => unsubscribe()),
              ),
            ),
        ),
      ),
    });
  };

/** The command that calls one function. */
export type CommandOf<Self, Reference extends FunctionReference<any>> = Command.Service<
  Self,
  FunctionPath<Reference>,
  FunctionArgs<Reference>,
  ReturnType<typeof schemas<Reference>>["success"],
  false,
  ReturnType<typeof schemas<Reference>>["error"],
  never
> & { readonly layer: Layer.Layer<Self, never, Client> };

const command = <Self, Reference extends FunctionReference<"mutation" | "action">>(
  reference: Reference,
  call: (
    client: ConvexClient,
    args: FunctionArgs<Reference>,
  ) => Promise<FunctionReturnType<Reference>>,
): CommandOf<Self, Reference> => {
  const name = nameOf(reference);
  const Base = Command.Service<Self>()(name, {
    ...schemas<Reference>(),
    // A command takes its arguments as they are: the fields are only for its log.
    args: Schema.Struct({}),
  });
  return Object.assign(Base, {
    layer: Base.toLayer(
      Effect.map(
        Client,
        (client) => (args: FunctionArgs<Reference>) =>
          Effect.tryPromise({
            try: () => call(client, args),
            catch: (cause) => callError<Reference>(name, cause),
          }),
      ),
    ),
  });
};

/** Run a mutation as a command: `$.run(AddMessage.make({ body }).pipe(Command.match(...)))`. */
export const Mutation =
  <Self>() =>
  <Reference extends FunctionReference<"mutation">>(reference: Reference) =>
    command<Self, Reference>(reference, (client, args) => client.mutation(reference, args));

/** Run an action as a command, like {@link Mutation}. */
export const Action =
  <Self>() =>
  <Reference extends FunctionReference<"action">>(reference: Reference) =>
    command<Self, Reference>(reference, (client, args) => client.action(reference, args));
