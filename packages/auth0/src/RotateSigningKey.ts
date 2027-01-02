import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link RotateSigningKey}. */
export type RotateSigningKeyClient = OperationClient<typeof auth0.postSigningKeys, never>;

/**
 * Rotate the Application Signing Key. Rotate the application signing key of
 * your tenant.
 *
 * It is tenant-level: bind it with no resource and pass the whole request.
 *
 * The host gets its own Machine to Machine application with the
 * `create:signing_keys` scope on the Management API (see `Auth0Bindings`).
 * Auth0 scopes are tenant-wide per object type: the token is not limited to
 * one object.
 *
 * Calls `POST /keys/signing/rotate`. The request and response are the
 * Management API's, as `@distilled.cloud/auth0` types them
 * (`PostSigningKeysRequest`).
 *
 * ### Rotate signing key
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const rotateSigningKey = yield* Auth0.RotateSigningKey();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* rotateSigningKey();
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.RotateSigningKeyHttp));
 * ```
 *
 * @binding
 * @product Security
 */
export interface RotateSigningKey extends Binding.Service<
  RotateSigningKey,
  "Auth0.RotateSigningKey",
  () => Effect.Effect<RotateSigningKeyClient>
> {}

export const RotateSigningKey = Binding.Service<RotateSigningKey>("Auth0.RotateSigningKey");
