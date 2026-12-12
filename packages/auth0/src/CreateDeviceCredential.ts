import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link CreateDeviceCredential}. */
export type CreateDeviceCredentialClient = OperationClient<
  typeof auth0.createDeviceCredentials,
  never
>;

/**
 * Create a device public key credential. Create a device credential public
 * key to manage refresh token rotation for a given `user_id`. Device
 * Credentials APIs are designed for ad-hoc administrative use only and
 * paging is by default enabled for GET requests.
 *
 * It is tenant-level: bind it with no resource and pass the whole request.
 *
 * The host gets its own Machine to Machine application with the
 * `create:current_user_device_credentials` scope on the Management API (see
 * `Auth0Bindings`). Auth0 scopes are tenant-wide per object type: the token
 * is not limited to one object.
 *
 * The request names no user: Auth0 registers the device for the token's
 * user. The host's token is a client-credentials token with no user, and
 * Auth0 answers it with `NotFound`.
 *
 * Calls `POST /device-credentials`. The request and response are the
 * Management API's, as `@distilled.cloud/auth0` types them
 * (`CreateDeviceCredentialsRequest`).
 *
 * ### Create device credential
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const createDeviceCredential = yield* Auth0.CreateDeviceCredential();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* createDeviceCredential({
 *         device_name: "Jane's iPhone",
 *         type: "public_key",
 *         value: "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE",
 *         device_id: "f9b0c2e8-3a4d-4b6e-9f1a-2c3d4e5f6a7b",
 *       });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.CreateDeviceCredentialHttp));
 * ```
 *
 * @binding
 * @product User Management
 */
export interface CreateDeviceCredential extends Binding.Service<
  CreateDeviceCredential,
  "Auth0.CreateDeviceCredential",
  () => Effect.Effect<CreateDeviceCredentialClient>
> {}

export const CreateDeviceCredential = Binding.Service<CreateDeviceCredential>(
  "Auth0.CreateDeviceCredential",
);
