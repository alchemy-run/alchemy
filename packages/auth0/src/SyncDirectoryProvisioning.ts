import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { ConnectionDirectoryProvisioning } from "./ConnectionDirectoryProvisioning.ts";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link SyncDirectoryProvisioning}. */
export type SyncDirectoryProvisioningClient = OperationClient<
  typeof auth0.postSynchronizations,
  "id"
>;

/**
 * Request an on-demand synchronization of the directory. Request an
 * on-demand synchronization of the directory.
 *
 * Bind it to the directory provisioning; the returned client fills `id` with
 * the directory provisioning's ID and takes the rest of the request.
 *
 * The host gets its own Machine to Machine application with the
 * `create:directory_provisionings` scope on the Management API (see
 * `Auth0Bindings`). Auth0 scopes are tenant-wide per object type: the token
 * is not limited to one object.
 *
 * Calls `POST /connections/{id}/directory-provisioning/synchronizations`.
 * The request and response are the Management API's, as
 * `@distilled.cloud/auth0` types them (`PostSynchronizationsRequest`).
 *
 * ### Sync directory provisioning
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const syncDirectoryProvisioning = yield* Auth0.SyncDirectoryProvisioning(MyConnectionDirectoryProvisioning);
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* syncDirectoryProvisioning();
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.SyncDirectoryProvisioningHttp));
 * ```
 *
 * @binding
 * @product Authentication
 */
export interface SyncDirectoryProvisioning extends Binding.Service<
  SyncDirectoryProvisioning,
  "Auth0.SyncDirectoryProvisioning",
  (provisioning: ConnectionDirectoryProvisioning) => Effect.Effect<SyncDirectoryProvisioningClient>
> {}

export const SyncDirectoryProvisioning = Binding.Service<SyncDirectoryProvisioning>(
  "Auth0.SyncDirectoryProvisioning",
);
