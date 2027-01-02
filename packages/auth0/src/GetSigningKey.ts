import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link GetSigningKey}. */
export type GetSigningKeyClient = OperationClient<typeof auth0.getSigningKey, never>;

/**
 * Get an Application Signing Key by its key id. Retrieve details of the
 * application signing key with the given ID.
 *
 * It is tenant-level: bind it with no resource and pass the whole request.
 *
 * The host gets its own Machine to Machine application with the
 * `read:signing_keys` scope on the Management API (see `Auth0Bindings`).
 * Auth0 scopes are tenant-wide per object type: the token is not limited to
 * one object.
 *
 * Calls `GET /keys/signing/{kid}`. The request and response are the
 * Management API's, as `@distilled.cloud/auth0` types them
 * (`GetSigningKeyRequest`).
 *
 * ### Get signing key
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const getSigningKey = yield* Auth0.GetSigningKey();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* getSigningKey({ kid: "21hi274Rp02112mgkUGma" });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.GetSigningKeyHttp));
 * ```
 *
 * @binding
 * @product Security
 */
export interface GetSigningKey extends Binding.Service<
  GetSigningKey,
  "Auth0.GetSigningKey",
  () => Effect.Effect<GetSigningKeyClient>
> {}

export const GetSigningKey = Binding.Service<GetSigningKey>("Auth0.GetSigningKey");
