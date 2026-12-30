import { Credentials, makeClientCredentials } from "@distilled.cloud/auth0/Credentials";
import { TokenRequestFailed } from "@distilled.cloud/auth0/Errors";
import { CurrentRuntimeContext } from "alchemy/RuntimeContext";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import { CREDENTIALS_ENV } from "../Auth0Bindings.ts";
import { UserInfoRequestFailed, UserInfoUnauthorized, type UserInfo } from "../GetUserInfo.ts";
import {
  AccessTokenInvalid,
  JwksRequestFailed,
  type AccessTokenClaims,
  type AccessTokenInvalidReason,
} from "../VerifyAccessToken.ts";

/**
 * The tenant's Authentication API (`/oauth/token`, `/.well-known/jwks.json`,
 * `/userinfo`) for the Auth0 runtime bindings.
 *
 * Distilled's Auth0 SDK is the Management API (`/api/v2`), so these calls
 * are made here over `HttpClient`, with typed errors. The client-credentials
 * exchange reuses distilled's `makeClientCredentials` with the API's
 * audience. JWTs are verified with WebCrypto, so no JWT library enters a
 * host's bundle (Auth0 caps an Action's code at 100 KB).
 */

const hostOf = (domain: string): string => domain.replace(/^https?:\/\//, "").replace(/\/+$/, "");

/** The ambient `HttpClient`, else `fetch`. */
const hostHttp = Effect.gen(function* () {
  const ambient = yield* Effect.serviceOption(HttpClient.HttpClient);
  return Option.isSome(ambient)
    ? ambient.value
    : yield* HttpClient.HttpClient.pipe(Effect.provide(FetchHttpClient.layer));
});

/** Outside a host (a script, a test): the tenant of the ambient credentials, else `AUTH0_DOMAIN`. */
const deployerDomain = Effect.gen(function* () {
  const ambient = yield* Effect.serviceOption(Credentials);
  if (Option.isSome(ambient)) {
    const config = yield* ambient.value.pipe(Effect.orDie);
    return hostOf(config.domain);
  }
  return hostOf(yield* Config.String(CREDENTIALS_ENV.domain).pipe(Effect.orDie));
});

/**
 * The tenant domain on this host, read when the binding's layer is built:
 * the `AUTH0_DOMAIN` the binding bound, or (with no host) the deployer's
 * tenant, resolved on first use. A host with no domain bound was deployed
 * without the binding, a defect.
 */
const domainOnHost = Effect.gen(function* () {
  const runtime = yield* CurrentRuntimeContext;
  if (globalThis.__ALCHEMY_RUNTIME__ && runtime !== undefined) {
    const domain = yield* runtime.get<string>(CREDENTIALS_ENV.domain);
    return domain === undefined
      ? Effect.die(new Error(`${CREDENTIALS_ENV.domain} is not bound on this host`))
      : Effect.succeed(hostOf(domain));
  }
  return yield* Effect.cached(deployerDomain);
});

// ---------------------------------------------------------------------------
// Client credentials (GetAccessToken)
// ---------------------------------------------------------------------------

/** The host application's credentials: bound on a host, else `AUTH0_*` (scripts). */
const applicationCredentials = Effect.gen(function* () {
  const runtime = yield* CurrentRuntimeContext;
  if (globalThis.__ALCHEMY_RUNTIME__ && runtime !== undefined) {
    const domain = yield* runtime.get<string>(CREDENTIALS_ENV.domain);
    const clientId = yield* runtime.get<string>(CREDENTIALS_ENV.clientId);
    const clientSecret = yield* runtime.get<string | Redacted.Redacted<string>>(
      CREDENTIALS_ENV.clientSecret,
    );
    return Effect.succeed({ domain, clientId, clientSecret });
  }
  return Effect.gen(function* () {
    const read = (name: string) => Config.String(name).pipe(Config.option, Effect.orDie);
    const clientSecret = yield* Config.Redacted(CREDENTIALS_ENV.clientSecret).pipe(
      Config.option,
      Effect.orDie,
    );
    return {
      domain: Option.getOrUndefined(yield* read(CREDENTIALS_ENV.domain)),
      clientId: Option.getOrUndefined(yield* read(CREDENTIALS_ENV.clientId)),
      clientSecret: Option.getOrUndefined(clientSecret),
    };
  });
});

/**
 * A client-credentials token source for one API, built when the binding is
 * bound: the token is requested on first use with the host application's
 * credentials and the API's `audience`, and reused until 60 seconds before
 * it expires (distilled's token cache). Concurrent first calls share one
 * exchange.
 */
export const makeAccessTokenSource = Effect.fn(function* (audience: Effect.Effect<string>) {
  const http = yield* hostHttp;
  const credentials = yield* applicationCredentials;
  const source = yield* Effect.cached(
    Effect.gen(function* () {
      const { domain, clientId, clientSecret } = yield* credentials;
      if (domain === undefined || clientId === undefined || clientSecret === undefined) {
        return yield* new TokenRequestFailed({
          message: `No Auth0 application credentials: ${CREDENTIALS_ENV.domain}, ${CREDENTIALS_ENV.clientId} and ${CREDENTIALS_ENV.clientSecret} are required`,
        });
      }
      return yield* makeClientCredentials({
        domain,
        clientId,
        clientSecret: Redacted.isRedacted(clientSecret)
          ? clientSecret
          : Redacted.make(clientSecret),
        audience: yield* audience,
      }).pipe(
        Effect.provideService(HttpClient.HttpClient, http),
        // A bound domain that is not a host name.
        Effect.catchTag("ConfigError", (error) =>
          Effect.fail(new TokenRequestFailed({ message: error.message })),
        ),
      );
    }),
  );
  return Effect.gen(function* () {
    const token = yield* source;
    const config = yield* token;
    return config.token;
  });
});

// ---------------------------------------------------------------------------
// JWT verification (VerifyAccessToken)
// ---------------------------------------------------------------------------

/** The WebCrypto parameters of each asymmetric algorithm Auth0 signs access tokens with. */
const ALGORITHMS: Record<
  string,
  { readonly key: RsaHashedImportParams; readonly verify: AlgorithmIdentifier | RsaPssParams }
> = {
  RS256: { key: { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, verify: "RSASSA-PKCS1-v1_5" },
  RS512: { key: { name: "RSASSA-PKCS1-v1_5", hash: "SHA-512" }, verify: "RSASSA-PKCS1-v1_5" },
  PS256: { key: { name: "RSA-PSS", hash: "SHA-256" }, verify: { name: "RSA-PSS", saltLength: 32 } },
};

/** Refetch the JWKS for an unknown `kid` at most this often. */
const JWKS_REFETCH_MS = 30_000;

/** Trust a fetched JWKS this long: past it, a key the tenant revoked is no longer accepted. */
const JWKS_MAX_AGE_MS = 10 * 60_000;

type Jwk = JsonWebKey & { readonly kid?: string };

const invalid = (reason: AccessTokenInvalidReason, message: string) =>
  new AccessTokenInvalid({ reason, message });

const BASE64URL = /^[A-Za-z0-9_-]+$/;

const fromBase64Url = (segment: string): Uint8Array<ArrayBuffer> => {
  const base64 = segment.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "="));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
};

const decodeSegment = (segment: string): Record<string, unknown> => {
  const value: unknown = JSON.parse(new TextDecoder().decode(fromBase64Url(segment)));
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("not a JSON object");
  }
  return value as Record<string, unknown>;
};

interface ParsedToken {
  readonly header: Record<string, unknown>;
  readonly claims: Record<string, unknown>;
  readonly signingInput: Uint8Array<ArrayBuffer>;
  readonly signature: Uint8Array<ArrayBuffer>;
}

const parseToken = (token: string) =>
  Effect.try({
    try: (): ParsedToken => {
      const parts = token.split(".");
      if (parts.length !== 3 || !parts.every((part) => BASE64URL.test(part))) {
        throw new Error("not three base64url segments");
      }
      const [header, payload, signature] = parts as [string, string, string];
      return {
        header: decodeSegment(header),
        claims: decodeSegment(payload),
        signingInput: new TextEncoder().encode(`${header}.${payload}`),
        signature: fromBase64Url(signature),
      };
    },
    catch: (cause) =>
      invalid("malformed", `The token is not a JWT: ${(cause as Error).message ?? cause}`),
  });

/**
 * The JWKS of an issuer, fetched on first use and cached; a `kid` the cache
 * doesn't hold fetches it again, at most every {@link JWKS_REFETCH_MS}, and
 * any `kid` does once the cache is {@link JWKS_MAX_AGE_MS} old.
 */
const makeJwks = Effect.fn(function* (issuer: Effect.Effect<string>) {
  const http = yield* hostHttp;
  const cache = yield* Ref.make<{ readonly keys: ReadonlyArray<Jwk>; readonly at: number }>({
    keys: [],
    at: Number.NEGATIVE_INFINITY,
  });
  const fetchKeys = Effect.gen(function* () {
    const url = `${yield* issuer}.well-known/jwks.json`;
    const response = yield* http
      .execute(HttpClientRequest.get(url).pipe(HttpClientRequest.acceptJson))
      .pipe(Effect.mapError((cause) => new JwksRequestFailed({ message: cause.message })));
    if (response.status !== 200) {
      return yield* new JwksRequestFailed({
        status: response.status,
        message: `GET /.well-known/jwks.json answered ${response.status}`,
      });
    }
    const body = yield* response.json.pipe(
      Effect.mapError(
        (cause) => new JwksRequestFailed({ status: response.status, message: cause.message }),
      ),
    );
    const keys = (body as { keys?: unknown })?.keys;
    if (!Array.isArray(keys)) {
      return yield* new JwksRequestFailed({
        status: response.status,
        message: "The JWKS response has no `keys`",
      });
    }
    const at = yield* Clock.currentTimeMillis;
    yield* Ref.set(cache, { keys: keys as Array<Jwk>, at });
    return keys as ReadonlyArray<Jwk>;
  });
  return Effect.fn(function* (kid: string) {
    const cached = yield* Ref.get(cache);
    const hit = cached.keys.find((key) => key.kid === kid);
    const age = (yield* Clock.currentTimeMillis) - cached.at;
    if (hit !== undefined && age < JWKS_MAX_AGE_MS) return hit;
    if (age < JWKS_REFETCH_MS) return undefined;
    const keys = yield* fetchKeys;
    return keys.find((key) => key.kid === kid);
  });
});

/** Verify a token's signature and claims against one API (see {@link VerifyAccessToken}). */
export const makeVerifier = Effect.fn(function* (input: {
  readonly audience: Effect.Effect<string>;
  readonly issuer: string | undefined;
  readonly clockToleranceSeconds: number;
}) {
  const domain = yield* domainOnHost;
  const issuer =
    input.issuer !== undefined
      ? Effect.succeed(input.issuer)
      : Effect.map(domain, (host) => `https://${host}/`);
  const jwks = yield* makeJwks(issuer);
  return Effect.fn(function* (token: string) {
    const parsed = yield* parseToken(token);
    const alg = parsed.header.alg;
    const algorithm =
      typeof alg === "string" && Object.hasOwn(ALGORITHMS, alg) ? ALGORITHMS[alg] : undefined;
    if (algorithm === undefined) {
      return yield* invalid("algorithm", `Tokens signed with ${String(alg)} are not verified`);
    }
    const kid = parsed.header.kid;
    const jwk = typeof kid === "string" ? yield* jwks(kid) : undefined;
    if (jwk === undefined) {
      return yield* invalid("unknownKey", `The tenant's JWKS has no key ${String(kid)}`);
    }
    const key = yield* Effect.tryPromise({
      try: () => crypto.subtle.importKey("jwk", jwk, algorithm.key, false, ["verify"]),
      catch: (cause) =>
        invalid("unknownKey", `The key ${String(kid)} could not be imported: ${String(cause)}`),
    });
    const valid = yield* Effect.tryPromise({
      try: () => crypto.subtle.verify(algorithm.verify, key, parsed.signature, parsed.signingInput),
      catch: (cause) =>
        invalid("signature", `The signature could not be checked: ${String(cause)}`),
    });
    if (!valid) return yield* invalid("signature", "The signature does not match");

    const claims = parsed.claims;
    const expectedIssuer = yield* issuer;
    if (claims.iss !== expectedIssuer) {
      return yield* invalid("issuer", `The token was issued by ${String(claims.iss)}`);
    }
    const audience = yield* input.audience;
    const aud = claims.aud;
    const audiences = Array.isArray(aud) ? aud : [aud];
    if (!audiences.includes(audience)) {
      return yield* invalid("audience", `The token is not for ${audience}`);
    }
    const now = (yield* Clock.currentTimeMillis) / 1000;
    const tolerance = input.clockToleranceSeconds;
    if (typeof claims.exp !== "number" || typeof claims.sub !== "string") {
      return yield* invalid("malformed", "The token has no `exp` or `sub` claim");
    }
    if (now > claims.exp + tolerance) return yield* invalid("expired", "The token has expired");
    if (typeof claims.nbf === "number" && now < claims.nbf - tolerance) {
      return yield* invalid("notYetValid", "The token is not valid yet");
    }
    return claims as unknown as AccessTokenClaims;
  });
});

// ---------------------------------------------------------------------------
// UserInfo (GetUserInfo)
// ---------------------------------------------------------------------------

/** `GET https://<domain>/userinfo` with a user's access token. */
export const makeUserInfo = Effect.gen(function* () {
  const http = yield* hostHttp;
  const domain = yield* domainOnHost;
  return Effect.fn(function* (accessToken: string) {
    const url = `https://${yield* domain}/userinfo`;
    const response = yield* http
      .execute(
        HttpClientRequest.get(url).pipe(
          HttpClientRequest.acceptJson,
          HttpClientRequest.bearerToken(accessToken),
        ),
      )
      .pipe(Effect.mapError((cause) => new UserInfoRequestFailed({ message: cause.message })));
    if (response.status === 401) {
      return yield* new UserInfoUnauthorized({
        message: "Auth0 refused the access token (401 Unauthorized)",
      });
    }
    if (response.status !== 200) {
      return yield* new UserInfoRequestFailed({
        status: response.status,
        message: `GET /userinfo answered ${response.status}`,
      });
    }
    const body = yield* response.json.pipe(
      Effect.mapError(
        (cause) => new UserInfoRequestFailed({ status: response.status, message: cause.message }),
      ),
    );
    if (typeof (body as { sub?: unknown })?.sub !== "string") {
      return yield* new UserInfoRequestFailed({
        status: response.status,
        message: "The /userinfo response has no `sub`",
      });
    }
    return body as UserInfo;
  });
});
