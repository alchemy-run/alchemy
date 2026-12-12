import * as Auth0 from "@alchemy.run/auth0";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { QuotesApi, READ_QUOTES } from "./api.ts";

/** The token of an `Authorization: Bearer <token>` header. */
const bearerToken = (authorization: string | undefined) =>
  authorization?.match(/^Bearer\s+(\S+)$/i)?.[1];

const unauthorized = (reason: string) =>
  HttpServerResponse.jsonUnsafe(
    { error: "invalid_token", reason },
    { status: 401, headers: { "www-authenticate": `Bearer error="invalid_token"` } },
  );

/**
 * The service being called. It trusts no network path: every request must
 * carry an access token Auth0 issued for {@link QuotesApi} with the
 * `read:quotes` scope, whoever sends it.
 *
 * `Auth0.VerifyAccessToken` checks the signature against the tenant's
 * public keys, the issuer, the audience and the expiry; the Worker checks
 * the scope itself. The binding gives the Worker only `AUTH0_DOMAIN`, no
 * Auth0 application.
 */
export default class Quotes extends Cloudflare.Worker<Quotes>()(
  "Quotes",
  { main: import.meta.url },
  Effect.gen(function* () {
    const verify = yield* Auth0.VerifyAccessToken(QuotesApi);

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const token = bearerToken(request.headers.authorization);
        if (token === undefined) return unauthorized("missing");

        const claims = yield* verify(token);
        if (!(claims.scope ?? "").split(" ").includes(READ_QUOTES)) {
          return HttpServerResponse.jsonUnsafe(
            { error: "insufficient_scope", required: READ_QUOTES },
            { status: 403 },
          );
        }
        return HttpServerResponse.jsonUnsafe({
          quote: "Simple things should be simple, complex things should be possible.",
          // Who called, as the token says: `<client id>@clients` for a
          // Machine to Machine token.
          caller: claims.sub,
          client: claims.azp,
          scope: claims.scope,
        });
      }).pipe(
        Effect.catchTag("Auth0.AccessTokenInvalid", (error) =>
          Effect.succeed(unauthorized(error.reason)),
        ),
        Effect.catchTag("Auth0.JwksRequestFailed", () =>
          Effect.succeed(
            HttpServerResponse.jsonUnsafe({ error: "temporarily_unavailable" }, { status: 503 }),
          ),
        ),
      ),
    };
  }).pipe(Effect.provide(Auth0.VerifyAccessTokenHttp)),
) {}
