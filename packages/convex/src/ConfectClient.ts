import type * as Ref from "@confect/core/Ref";
import * as HttpClient from "@confect/js/HttpClient";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Schema from "effect/Schema";
import type { Deployment } from "./Deployment.ts";

/** A failure a Confect call can end with, beyond the function's own error. */
export type ConfectClientError = HttpClient.HttpClientError | Schema.SchemaError;

/**
 * Calls a Confect app's public functions by their generated refs. Arguments
 * are encoded and results decoded with the function's schemas, and a failure
 * its spec declares arrives as its own tagged error.
 */
export interface ConfectClientService {
  query<Query extends Ref.AnyPublicQuery>(
    ref: Query,
    ...args: Ref.OptionalArgs<Query>
  ): Effect.Effect<Ref.Returns<Query>, Ref.Error<Query> | ConfectClientError, RuntimeContext>;
  mutation<Mutation extends Ref.AnyPublicMutation>(
    ref: Mutation,
    ...args: Ref.OptionalArgs<Mutation>
  ): Effect.Effect<Ref.Returns<Mutation>, Ref.Error<Mutation> | ConfectClientError, RuntimeContext>;
  action<Action extends Ref.AnyPublicAction>(
    ref: Action,
    ...args: Ref.OptionalArgs<Action>
  ): Effect.Effect<Ref.Returns<Action>, Ref.Error<Action> | ConfectClientError, RuntimeContext>;
}

/**
 * Call a Confect app's functions from a Worker, Lambda or other host, typed
 * by the refs `confect codegen` generates.
 *
 * It needs no credentials and grants nothing: the host gets the deployment's
 * URL, and Confect's own `HttpClient` from `@confect/js` makes the calls.
 *
 * ### Calling Functions
 * **Example:** Run a query in a Worker
 * ```typescript
 * import { ConfectClient, ConfectClientHttp } from "@alchemy.run/convex/ConfectClient";
 * import refs from "../confect/_generated/refs";
 *
 * Effect.gen(function* () {
 *   const convex = yield* ConfectClient(Backend);
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const notes = yield* convex.query(refs.public.notes.list);
 *       return yield* HttpServerResponse.json(notes);
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(ConfectClientHttp));
 * ```
 *
 * **Example:** Handle a declared failure
 * ```typescript
 * const note = yield* convex.query(refs.public.notes.getOrFail, { noteId }).pipe(
 *   Effect.catchTag("NoteNotFound", () => Effect.succeed(undefined)),
 * );
 * ```
 *
 * @binding
 * @product Functions
 */
export interface ConfectClient extends Binding.Service<
  ConfectClient,
  "Convex.ConfectClient",
  (deployment: Deployment) => Effect.Effect<ConfectClientService>
> {}

export const ConfectClient = Binding.Service<ConfectClient>("Convex.ConfectClient");

/** Confect's `HttpClient` over the deployment's URL, usable from any host. */
export const ConfectClientHttp = Layer.effect(
  ConfectClient,
  Effect.succeed(
    Effect.fn(function* (deployment: Deployment) {
      const url = yield* deployment.url;
      // Made on the first call: the URL is only known once the host runs.
      let client: HttpClient.HttpClient | undefined;
      const connected = Effect.gen(function* () {
        if (client === undefined) {
          client = yield* HttpClient.HttpClient.pipe(Effect.provide(HttpClient.layer(yield* url)));
        }
        return client;
      });
      return {
        query: (ref, ...args) => Effect.flatMap(connected, (c) => c.query(ref, ...args)),
        mutation: (ref, ...args) => Effect.flatMap(connected, (c) => c.mutation(ref, ...args)),
        action: (ref, ...args) => Effect.flatMap(connected, (c) => c.action(ref, ...args)),
      } satisfies ConfectClientService;
    }),
  ),
);
