import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link RekeyEncryptionKeys}. */
export type RekeyEncryptionKeysClient = OperationClient<typeof auth0.postEncryptionRekey, never>;

/**
 * Rekey the key hierarchy. Perform rekeying operation on the key hierarchy.
 *
 * It is tenant-level: bind it with no resource and pass the whole request.
 *
 * The host gets its own Machine to Machine application with the
 * `create:encryption_keys` scope on the Management API (see
 * `Auth0Bindings`). Auth0 scopes are tenant-wide per object type: the token
 * is not limited to one object.
 *
 * Calls `POST /keys/encryption/rekey`. The request and response are the
 * Management API's, as `@distilled.cloud/auth0` types them
 * (`PostEncryptionRekeyRequest`).
 *
 * ### Rekey encryption keys
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const rekeyEncryptionKeys = yield* Auth0.RekeyEncryptionKeys();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* rekeyEncryptionKeys();
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.RekeyEncryptionKeysHttp));
 * ```
 *
 * @binding
 * @product Security
 */
export interface RekeyEncryptionKeys extends Binding.Service<
  RekeyEncryptionKeys,
  "Auth0.RekeyEncryptionKeys",
  () => Effect.Effect<RekeyEncryptionKeysClient>
> {}

export const RekeyEncryptionKeys = Binding.Service<RekeyEncryptionKeys>(
  "Auth0.RekeyEncryptionKeys",
);
