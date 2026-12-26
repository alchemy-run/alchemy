import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link ListSigningKeys}. */
export type ListSigningKeysClient = OperationClient<typeof auth0.getSigningKeys, never>;

/**
 * Get all Application Signing Keys. Retrieve details of all the application
 * signing keys associated with your tenant.
 *
 * It is tenant-level: bind it with no resource and pass the whole request.
 *
 * The host gets its own Machine to Machine application with the
 * `read:signing_keys` scope on the Management API (see `Auth0Bindings`).
 * Auth0 scopes are tenant-wide per object type: the token is not limited to
 * one object.
 *
 * Calls `GET /keys/signing`. The request and response are the Management
 * API's, as `@distilled.cloud/auth0` types them (`GetSigningKeysRequest`).
 *
 * ### List signing keys
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const listSigningKeys = yield* Auth0.ListSigningKeys();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* listSigningKeys();
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.ListSigningKeysHttp));
 * ```
 *
 * @binding
 * @product Security
 */
export interface ListSigningKeys extends Binding.Service<
  ListSigningKeys,
  "Auth0.ListSigningKeys",
  () => Effect.Effect<ListSigningKeysClient>
> {}

export const ListSigningKeys = Binding.Service<ListSigningKeys>("Auth0.ListSigningKeys");
