import * as Auth0 from "@alchemy.run/auth0";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { OrdersApi } from "./api.ts";

/** The scope `GET /orders` requires. */
export const READ_ORDERS = "read:orders";

/** The token of an `Authorization: Bearer <token>` header. */
const bearerToken = (authorization: string | undefined) =>
  authorization?.match(/^Bearer\s+(\S+)$/i)?.[1];

/** A 401 that tells the caller which check refused its token. */
const unauthorized = (reason: string) =>
  HttpServerResponse.jsonUnsafe(
    { error: "invalid_token", reason },
    { status: 401, headers: { "www-authenticate": `Bearer error="invalid_token"` } },
  );

/**
 * The Orders API, served by a Cloudflare Worker. Every request must carry
 * an access token Auth0 issued for {@link OrdersApi}.
 *
 * `Auth0.VerifyAccessToken(OrdersApi)` checks the token's signature
 * against the tenant's public keys (fetched once and cached), its issuer,
 * that its audience is the API, and its expiry. The binding calls only the
 * tenant's public endpoints, so the Worker gets no Auth0 application and no
 * secret: only `AUTH0_DOMAIN`.
 *
 * The binding does not check scopes: the Worker reads `claims.scope` for
 * the operation.
 */
export default class Api extends Cloudflare.Worker<Api>()(
  "Api",
  { main: import.meta.url },
  Effect.gen(function* () {
    const verify = yield* Auth0.VerifyAccessToken(OrdersApi);

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const token = bearerToken(request.headers.authorization);
        if (token === undefined) return unauthorized("missing");

        const claims = yield* verify(token);

        const url = new URL(request.url, "http://api");
        if (request.method !== "GET" || url.pathname !== "/orders") {
          return HttpServerResponse.jsonUnsafe({ error: "not_found" }, { status: 404 });
        }
        if (!(claims.scope ?? "").split(" ").includes(READ_ORDERS)) {
          return HttpServerResponse.jsonUnsafe(
            { error: "insufficient_scope", required: READ_ORDERS },
            { status: 403 },
          );
        }
        return HttpServerResponse.jsonUnsafe({
          caller: claims.sub,
          client: claims.azp,
          scope: claims.scope,
          orders: [{ id: "ord_1", total: 42 }],
        });
      }).pipe(
        Effect.catchTag("Auth0.AccessTokenInvalid", (error) =>
          Effect.succeed(unauthorized(error.reason)),
        ),
        // The tenant's keys could not be fetched: not the caller's fault.
        Effect.catchTag("Auth0.JwksRequestFailed", () =>
          Effect.succeed(
            HttpServerResponse.jsonUnsafe({ error: "temporarily_unavailable" }, { status: 503 }),
          ),
        ),
      ),
    };
  }).pipe(Effect.provide(Auth0.VerifyAccessTokenHttp)),
) {}
