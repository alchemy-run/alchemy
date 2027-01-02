import type * as auth0 from "@distilled.cloud/auth0/unstable/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link ListRefreshTokens}. */
export type ListRefreshTokensClient = OperationClient<typeof auth0.getRefreshTokens, never>;

/**
 * Get refresh tokens. Retrieve a paginated list of refresh tokens for a
 * specific user, with optional filtering by client ID. Results are sorted by
 * credential_id ascending.
 *
 * It is tenant-level: bind it with no resource and pass the whole request.
 * The client also has `.pages` and `.items`, which stream every page of the
 * result as it is read.
 *
 * The host gets its own Machine to Machine application with the
 * `read:refresh_tokens` scope on the Management API (see `Auth0Bindings`).
 * Auth0 scopes are tenant-wide per object type: the token is not limited to
 * one object.
 *
 * Calls `GET /refresh-tokens`. The request and response are the Management
 * API's, as `@distilled.cloud/auth0` types them (`GetRefreshTokensRequest`).
 * An Early Access operation: the tenant must have the feature enabled.
 *
 * ### List refresh tokens
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const listRefreshTokens = yield* Auth0.ListRefreshTokens();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* listRefreshTokens({ user_id: "auth0|5f7c8ec7c33c6c004bbafe82" });
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.ListRefreshTokensHttp));
 * ```
 *
 * @binding
 * @product User Management
 */
export interface ListRefreshTokens extends Binding.Service<
  ListRefreshTokens,
  "Auth0.ListRefreshTokens",
  () => Effect.Effect<ListRefreshTokensClient>
> {}

export const ListRefreshTokens = Binding.Service<ListRefreshTokens>("Auth0.ListRefreshTokens");
