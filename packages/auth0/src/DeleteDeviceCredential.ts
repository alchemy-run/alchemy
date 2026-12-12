import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link DeleteDeviceCredential}. */
export type DeleteDeviceCredentialClient = OperationClient<
  typeof auth0.deleteDeviceCredentials,
  never
>;

/**
 * Delete a device credential. Permanently delete a device credential (such
 * as a refresh token or public key) with the given ID.
 *
 * It is tenant-level: bind it with no resource and pass the whole request.
 *
 * The host gets its own Machine to Machine application with the
 * `delete:device_credentials` scope on the Management API (see
 * `Auth0Bindings`). Auth0 scopes are tenant-wide per object type: the token
 * is not limited to one object.
 *
 * Calls `DELETE /device-credentials/{id}`. The request and response are the
 * Management API's, as `@distilled.cloud/auth0` types them
 * (`DeleteDeviceCredentialsRequest`).
 *
 * ### Delete device credential
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const deleteDeviceCredential = yield* Auth0.DeleteDeviceCredential();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* deleteDeviceCredential({ id: "dcr_0123456789abcdef" });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.DeleteDeviceCredentialHttp));
 * ```
 *
 * @binding
 * @product User Management
 */
export interface DeleteDeviceCredential extends Binding.Service<
  DeleteDeviceCredential,
  "Auth0.DeleteDeviceCredential",
  () => Effect.Effect<DeleteDeviceCredentialClient>
> {}

export const DeleteDeviceCredential = Binding.Service<DeleteDeviceCredential>(
  "Auth0.DeleteDeviceCredential",
);
