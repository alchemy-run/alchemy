import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link LinkUserIdentity}. */
export type LinkUserIdentityClient = OperationClient<typeof auth0.postIdentities, never>;

/**
 * Link a User Account. Link two user accounts together forming a primary and
 * secondary relationship. On successful linking, the endpoint returns the
 * new array of the primary account identities.
 *
 * It is tenant-level: bind it with no resource and pass the whole request.
 *
 * The host gets its own Machine to Machine application with the
 * `update:users` scope on the Management API (see `Auth0Bindings`). Auth0
 * scopes are tenant-wide per object type: the token is not limited to one
 * object. (`update:current_user_identities` is for a user's own token: a
 * client-credentials token with it is refused with 403 "User to be acted on
 * does not match subject in bearer token".)
 *
 * Calls `POST /users/{id}/identities`. The request and response are the
 * Management API's, as `@distilled.cloud/auth0` types them
 * (`PostIdentitiesRequest`).
 *
 * ### Link user identity
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const linkUserIdentity = yield* Auth0.LinkUserIdentity();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* linkUserIdentity({
 *         id: "auth0|5f7c8ec7c33c6c004bbafe82",
 *         provider: "auth0",
 *         user_id: "5f7c8ec7c33c6c004bbafe83",
 *       });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.LinkUserIdentityHttp));
 * ```
 *
 * @binding
 * @product User Management
 */
export interface LinkUserIdentity extends Binding.Service<
  LinkUserIdentity,
  "Auth0.LinkUserIdentity",
  () => Effect.Effect<LinkUserIdentityClient>
> {}

export const LinkUserIdentity = Binding.Service<LinkUserIdentity>("Auth0.LinkUserIdentity");
