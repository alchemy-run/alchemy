import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Data from "effect/Data";
import type * as Effect from "effect/Effect";
import type { ResourceServer } from "./ResourceServer.ts";

/**
 * Why an access token was refused:
 *
 * - `malformed`: not a JWT (three base64url segments of JSON), or a
 *   required claim (`exp`) is missing;
 * - `algorithm`: signed with an algorithm other than `RS256`, `RS512` or
 *   `PS256` (an `HS256` token is signed with the API's secret, which the
 *   binding does not hold);
 * - `unknownKey`: its `kid` is not in the tenant's JWKS, even after
 *   fetching it again;
 * - `signature`: the signature does not match the header and payload;
 * - `issuer`: `iss` is not the tenant (`https://<domain>/`);
 * - `audience`: `aud` does not include the API's `identifier`;
 * - `expired`: `exp` is in the past;
 * - `notYetValid`: `nbf` is in the future.
 */
export type AccessTokenInvalidReason =
  | "malformed"
  | "algorithm"
  | "unknownKey"
  | "signature"
  | "issuer"
  | "audience"
  | "expired"
  | "notYetValid";

/** The access token failed verification; `reason` says which check refused it. */
export class AccessTokenInvalid extends Data.TaggedError("Auth0.AccessTokenInvalid")<{
  readonly reason: AccessTokenInvalidReason;
  readonly message: string;
}> {}

/** The tenant's JWKS (`/.well-known/jwks.json`) could not be fetched or read. */
export class JwksRequestFailed extends Data.TaggedError("Auth0.JwksRequestFailed")<{
  /** HTTP status of the response, when there was one. */
  readonly status?: number;
  readonly message: string;
}> {}

/**
 * The claims of a verified access token. Auth0 adds custom claims (from an
 * Action's `setCustomClaim`) under their namespaced names.
 */
export interface AccessTokenClaims {
  /** Issuer: `https://<tenant domain>/`. */
  readonly iss: string;
  /** Subject: a user ID, or `<client id>@clients` for a client-credentials token. */
  readonly sub: string;
  /** Audience: the API's identifier, or a list holding it (and `/userinfo`). */
  readonly aud: string | ReadonlyArray<string>;
  /** Expiry, in seconds since the epoch. */
  readonly exp: number;
  /** Issue time, in seconds since the epoch. */
  readonly iat?: number;
  /** Space-separated scopes the token grants. */
  readonly scope?: string;
  /** Client ID of the application the token was issued to. */
  readonly azp?: string;
  /** Grant type, e.g. `client-credentials`. */
  readonly gty?: string;
  /** RBAC permissions, with an `_authz` token dialect. */
  readonly permissions?: ReadonlyArray<string>;
  /** Organization ID, when the token was issued for an organization. */
  readonly org_id?: string;
  readonly [claim: string]: unknown;
}

/** Options of {@link VerifyAccessToken}. */
export interface VerifyAccessTokenOptions {
  /**
   * Issuer the tokens must carry, with its trailing slash. Set it when
   * applications log in through a custom domain: tokens issued there carry
   * `https://<custom domain>/`, and the JWKS is fetched from it.
   * @default `https://<tenant domain>/`
   */
  readonly issuer?: string;
  /**
   * Seconds of clock skew tolerated on `exp` and `nbf`.
   * @default 5
   */
  readonly clockToleranceSeconds?: number;
}

/**
 * Verify an access token Auth0 issued for a {@link ResourceServer}: its
 * signature against the tenant's JSON Web Key Set, its issuer, that its
 * audience includes the API's `identifier`, and `exp`/`nbf`. Returns the
 * token's claims, or fails with {@link AccessTokenInvalid} and the reason.
 *
 * It runs on any host (a Worker, a Lambda, an Action) with WebCrypto and no
 * JWT library. The JWKS is fetched on first use and cached per host
 * instance for 10 minutes, after which a signing key you revoked is no
 * longer trusted; a token signed with a key the cache doesn't hold (after a
 * signing key rotation) fetches it again, at most every 30 seconds. Tokens
 * signed with `RS256` (Auth0's default), `RS512` or `PS256` are verified;
 * `HS256` APIs sign with a shared secret and are refused (`algorithm`).
 *
 * The binding calls only the tenant's public endpoints: the host gets no
 * application and no client grant, only `AUTH0_DOMAIN`. Scopes are not
 * checked: read `claims.scope` (or `claims.permissions` with RBAC) for the
 * operation.
 *
 * ### Protecting an API
 * **Example:** Verify the bearer token of every request in a Worker
 * ```typescript
 * const Orders = yield* Auth0.ResourceServer("Orders", {
 *   scopes: [{ value: "read:orders" }],
 * });
 *
 * Effect.gen(function* () {
 *   const verify = yield* Auth0.VerifyAccessToken(Orders);
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const request = yield* HttpServerRequest;
 *       const token = request.headers.authorization?.replace(/^Bearer /, "") ?? "";
 *       const claims = yield* verify(token);
 *       if (!claims.scope?.split(" ").includes("read:orders")) {
 *         return HttpServerResponse.text("forbidden", { status: 403 });
 *       }
 *       return yield* HttpServerResponse.json({ caller: claims.sub });
 *     }).pipe(
 *       Effect.catchTag("Auth0.AccessTokenInvalid", (error) =>
 *         Effect.succeed(HttpServerResponse.text(error.reason, { status: 401 })),
 *       ),
 *       Effect.orDie,
 *     ),
 *   };
 * }).pipe(Effect.provide(Auth0.VerifyAccessTokenHttp));
 * ```
 *
 * ### Custom domains
 * **Example:** Accept tokens issued through a custom domain
 * ```typescript
 * const verify = yield* Auth0.VerifyAccessToken(Orders, {
 *   issuer: "https://login.example.com/",
 * });
 * ```
 *
 * @binding
 * @product APIs
 */
export interface VerifyAccessToken extends Binding.Service<
  VerifyAccessToken,
  "Auth0.VerifyAccessToken",
  (
    resourceServer: ResourceServer,
    options?: VerifyAccessTokenOptions,
  ) => Effect.Effect<
    (
      token: string,
    ) => Effect.Effect<AccessTokenClaims, AccessTokenInvalid | JwksRequestFailed, RuntimeContext>
  >
> {}

export const VerifyAccessToken = Binding.Service<VerifyAccessToken>("Auth0.VerifyAccessToken");
