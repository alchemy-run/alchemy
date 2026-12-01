/**
 * The tokens a gateway makes for one of its origins. Each is a JWT (RFC
 * 7519) signed with the gateway's own secret (HS256), by Effect's
 * `effect/jose`: `aud` is the origin it opens and `exp` is when it stops
 * working. The gateway checks one without storing it, and it opens nothing
 * else the gateway holds.
 */
import { Mac, SecureRandom } from "effect/crypto";
import * as Effect from "effect/Effect";
import { Base64Url } from "effect/encoding";
import { Jwk, Jwt } from "effect/jose";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

const Claims = Schema.Struct({ aud: Schema.String, exp: Schema.Number });

const WebCrypto = Mac.layerWebCrypto.pipe(Layer.provide(SecureRandom.layerWebCrypto));

const key = (secret: string) =>
  Jwk.importSecret(Redacted.make({ kty: "oct", k: Base64Url.encode(secret) } as const), "HS256");

/** A token for `origin`, good until `expires` (epoch milliseconds). */
export const originToken = (
  secret: string,
  origin: string,
  expires: number,
): Effect.Effect<string> =>
  Effect.flatMap(key(secret), (key) =>
    // A JWT's `exp` is in seconds.
    Jwt.sign(Claims, { aud: origin, exp: Math.floor(expires / 1000) }, key),
  ).pipe(Effect.map(Redacted.value), Effect.orDie, Effect.provide(WebCrypto));

/**
 * The origin a token is for, if this gateway signed it and it has not
 * expired. The clock is Effect's.
 */
export const originOf = (secret: string, token: string): Effect.Effect<string | undefined> =>
  Effect.flatMap(key(secret), (key) =>
    Jwt.verify(Claims, token, key, { requiredClaims: ["aud", "exp"] }),
  ).pipe(
    Effect.map((verified) => verified.claims.aud),
    Effect.orElseSucceed(() => undefined),
    Effect.provide(WebCrypto),
  );
