import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link RegenerateUserRecoveryCode}. */
export type RegenerateUserRecoveryCodeClient = OperationClient<
  typeof auth0.postRecoveryCodeRegeneration,
  never
>;

/**
 * Generate New Multi-factor Authentication (MFA) Recovery Code. Remove an
 * existing multi-factor authentication (MFA) [recovery
 * code](https://auth0.com/docs/secure/multi-factor-authentication/reset-user-mfa)
 * and generate a new one. If a user cannot access the original device or
 * account used for MFA enrollment, they can use a recovery code to
 * authenticate.
 *
 * It is tenant-level: bind it with no resource and pass the whole request.
 *
 * The host gets its own Machine to Machine application with the
 * `update:users` scope on the Management API (see `Auth0Bindings`). Auth0
 * scopes are tenant-wide per object type: the token is not limited to one
 * object.
 *
 * Calls `POST /users/{id}/recovery-code-regeneration`. The request and
 * response are the Management API's, as `@distilled.cloud/auth0` types them
 * (`PostRecoveryCodeRegenerationRequest`).
 *
 * ### Regenerate user recovery code
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const regenerateUserRecoveryCode = yield* Auth0.RegenerateUserRecoveryCode();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* regenerateUserRecoveryCode({ id: "auth0|5f7c8ec7c33c6c004bbafe82" });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.RegenerateUserRecoveryCodeHttp));
 * ```
 *
 * @binding
 * @product User Management
 */
export interface RegenerateUserRecoveryCode extends Binding.Service<
  RegenerateUserRecoveryCode,
  "Auth0.RegenerateUserRecoveryCode",
  () => Effect.Effect<RegenerateUserRecoveryCodeClient>
> {}

export const RegenerateUserRecoveryCode = Binding.Service<RegenerateUserRecoveryCode>(
  "Auth0.RegenerateUserRecoveryCode",
);
