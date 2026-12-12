import type { TokenRequestFailed } from "@distilled.cloud/auth0/Errors";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";
import type { ResourceServer } from "./ResourceServer.ts";

/** Options of {@link GetAccessToken}. */
export interface GetAccessTokenOptions {
  /**
   * Scopes of the API the host's application is granted, and its tokens
   * carry. They must be scopes the API declares. Bindings on one host to
   * the same API share one grant, holding the union of their scopes.
   * @default []
   */
  readonly scopes?: ReadonlyArray<string>;
}

/**
 * Get a client-credentials access token for a {@link ResourceServer} (an
 * API), to call it from another runtime: service-to-service auth with the
 * calling host's own identity.
 *
 * The host gets its own Machine to Machine application (shared with the
 * host's other Auth0 bindings, see `Auth0Bindings`) and a client grant
 * from it to the API holding `scopes`. Its credentials are bound into the
 * host as secrets (`AUTH0_DOMAIN`, `AUTH0_CLIENT_ID`,
 * `AUTH0_CLIENT_SECRET`). The token is requested on the first call and
 * reused until 60 seconds before it expires, per host instance: Auth0 plans
 * cap the Machine to Machine tokens a tenant issues per month.
 *
 * Its claims: `aud` is the API's `identifier`, `azp` the host
 * application's client ID, `sub` `<client id>@clients`, and `scope` the
 * granted scopes. The API verifies it with {@link VerifyAccessToken}.
 *
 * There is no keyless path yet: Auth0's workload identity federation (an
 * application that trusts a host's signed OIDC token) is Early Access, and
 * Auth0 Actions issue no identity token.
 *
 * ### Calling another API
 * **Example:** Call an API protected by Auth0 from a Lambda
 * ```typescript
 * const Orders = yield* Auth0.ResourceServer("Orders", {
 *   scopes: [{ value: "read:orders" }],
 * });
 *
 * Effect.gen(function* () {
 *   const getToken = yield* Auth0.GetAccessToken(Orders, { scopes: ["read:orders"] });
 *   const client = yield* HttpClient.HttpClient;
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const token = yield* getToken();
 *       const response = yield* client.execute(
 *         HttpClientRequest.get("https://orders.example.com/orders").pipe(
 *           HttpClientRequest.bearerToken(Redacted.value(token)),
 *         ),
 *       );
 *       return yield* HttpServerResponse.json(yield* response.json);
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.GetAccessTokenHttp));
 * ```
 *
 * @binding
 * @product APIs
 */
export interface GetAccessToken extends Binding.Service<
  GetAccessToken,
  "Auth0.GetAccessToken",
  (
    resourceServer: ResourceServer,
    options?: GetAccessTokenOptions,
  ) => Effect.Effect<
    () => Effect.Effect<Redacted.Redacted<string>, TokenRequestFailed, RuntimeContext>
  >
> {}

export const GetAccessToken = Binding.Service<GetAccessToken>("Auth0.GetAccessToken");
