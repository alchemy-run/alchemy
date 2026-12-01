/**
 * The tokens a gateway makes for one of its origins. Each is a JWT (RFC
 * 7519) signed with the gateway's own secret (HS256): `aud` is the origin
 * it opens and `exp` is when it stops working. The gateway checks one
 * without storing it, and it opens nothing else the gateway holds.
 */
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { jwtVerify, SignJWT } from "jose";

const key = (secret: string) => new TextEncoder().encode(secret);

/** A token for `origin`, good until `expires` (epoch milliseconds). */
export const originToken = (secret: string, origin: string, expires: number) =>
  Effect.promise(() =>
    new SignJWT()
      .setProtectedHeader({ alg: "HS256" })
      .setAudience(origin)
      // A JWT's `exp` is in seconds.
      .setExpirationTime(Math.floor(expires / 1000))
      .sign(key(secret)),
  );

/** The origin a token is for, if this gateway signed it and it has not expired. */
export const originOf = (
  secret: string,
  token: string,
  now: number,
): Effect.Effect<string | undefined> =>
  Effect.tryPromise(() =>
    jwtVerify(token, key(secret), {
      algorithms: ["HS256"],
      requiredClaims: ["aud", "exp"],
      currentDate: DateTime.toDateUtc(DateTime.makeUnsafe(now)),
    }),
  ).pipe(
    Effect.map(({ payload }) => (typeof payload.aud === "string" ? payload.aud : undefined)),
    Effect.orElseSucceed(() => undefined),
  );
