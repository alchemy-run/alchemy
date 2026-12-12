import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link ListDeviceCredentials}. */
export type ListDeviceCredentialsClient = OperationClient<typeof auth0.getDeviceCredentials, never>;

/**
 * Retrieve device credentials. Retrieve device credential information
 * (`public_key`, `refresh_token`, or `rotating_refresh_token`) associated
 * with a specific user.
 *
 * It is tenant-level: bind it with no resource and pass the whole request.
 * The client also has `.pages` and `.items`, which stream every page of the
 * result as it is read.
 *
 * The host gets its own Machine to Machine application with the
 * `read:device_credentials` scope on the Management API (see
 * `Auth0Bindings`). Auth0 scopes are tenant-wide per object type: the token
 * is not limited to one object.
 *
 * Calls `GET /device-credentials`. The request and response are the
 * Management API's, as `@distilled.cloud/auth0` types them
 * (`GetDeviceCredentialsRequest`).
 *
 * ### List device credentials
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const listDeviceCredentials = yield* Auth0.ListDeviceCredentials();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* listDeviceCredentials({
 *         user_id: "auth0|5f7c8ec7c33c6c004bbafe82",
 *       });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.ListDeviceCredentialsHttp));
 * ```
 *
 * @binding
 * @product User Management
 */
export interface ListDeviceCredentials extends Binding.Service<
  ListDeviceCredentials,
  "Auth0.ListDeviceCredentials",
  () => Effect.Effect<ListDeviceCredentialsClient>
> {}

export const ListDeviceCredentials = Binding.Service<ListDeviceCredentials>(
  "Auth0.ListDeviceCredentials",
);
