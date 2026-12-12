import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { Client } from "./Client.ts";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link RotateClientSecret}. */
export type RotateClientSecretClient = OperationClient<typeof auth0.postRotateSecret, "id">;

/**
 * Rotate a client secret. Rotate a client secret.
 *
 * Bind it to the application; the returned client fills `id` with the
 * application's ID and takes the rest of the request.
 *
 * The host gets its own Machine to Machine application with the
 * `update:client_keys` scope on the Management API (see `Auth0Bindings`).
 * Auth0 scopes are tenant-wide per object type: the token is not limited to
 * one object.
 *
 * Calls `POST /clients/{id}/rotate-secret`. The request and response are the
 * Management API's, as `@distilled.cloud/auth0` types them
 * (`PostRotateSecretRequest`).
 *
 * ### Rotate client secret
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const rotateClientSecret = yield* Auth0.RotateClientSecret(MyClient);
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* rotateClientSecret();
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.RotateClientSecretHttp));
 * ```
 *
 * @binding
 * @product Applications
 */
export interface RotateClientSecret extends Binding.Service<
  RotateClientSecret,
  "Auth0.RotateClientSecret",
  (client: Client) => Effect.Effect<RotateClientSecretClient>
> {}

export const RotateClientSecret = Binding.Service<RotateClientSecret>("Auth0.RotateClientSecret");
