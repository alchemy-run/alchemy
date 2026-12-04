// The check of a Cloudflare Access token, `Cf-Access-Jwt-Assertion`, as the Access docs describe:
// an RS256 signature by a key of the issuing team, the application's audience, and the expiry.
// Cloudflare gives each application its `aud` and signs with keys that only it holds, so a token
// of another team or of another application fails.
//
// @see https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Schema from "effect/Schema";
import { type Caller, Gate } from "../Services.ts";

/** The issuer of a team: `https://<team>.cloudflareaccess.com`, whose keys are at `/cdn-cgi/access/certs`. */
const TEAM_ISSUER = /^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/;

const decodePart = <S extends Schema.ConstraintDecoder<unknown>>(schema: S, part: string) =>
  Effect.fromResult(Base64Url.decodeString(part)).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(schema))),
  );

const Header = Schema.Struct({ alg: Schema.Literal("RS256"), kid: Schema.String });
const Claims = Schema.Struct({
  iss: Schema.String,
  aud: Schema.Union([Schema.String, Schema.Array(Schema.String)]),
  exp: Schema.Number,
  nbf: Schema.optionalKey(Schema.Number),
  sub: Schema.optionalKey(Schema.String),
});
const decodeKeys = Schema.decodeUnknownEffect(
  Schema.Struct({
    keys: Schema.Array(
      Schema.Struct({
        kid: Schema.String,
        kty: Schema.Literal("RSA"),
        n: Schema.String,
        e: Schema.String,
      }),
    ),
  }),
);

const RS256 = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };

/**
 * The caller of `token` when it is an Access token for the application `audience` that is valid at
 * `now`, in milliseconds, else `undefined`. The person is the token's `sub`, the id of the user. A
 * service token has none, and is no caller. `keysOf` gives the JSON of a team's key set from its URL.
 * Any failure is `undefined`.
 */
export const verifyAccessToken = (
  token: string | undefined,
  audience: string,
  now: number,
  keysOf: (url: string) => Promise<unknown>,
): Effect.Effect<Caller | undefined> =>
  Effect.gen(function* () {
    const [headerPart, claimsPart, signaturePart, ...rest] = token?.split(".") ?? [];
    if (
      headerPart === undefined ||
      claimsPart === undefined ||
      signaturePart === undefined ||
      rest.length > 0
    ) {
      return undefined;
    }
    const header = yield* decodePart(Header, headerPart);
    const { iss, aud, exp, nbf, sub } = yield* decodePart(Claims, claimsPart);
    // A copy over an `ArrayBuffer`, which `verify` takes.
    const signature = new Uint8Array(yield* Effect.fromResult(Base64Url.decode(signaturePart)));
    if (
      sub === undefined ||
      sub === "" ||
      !TEAM_ISSUER.test(iss) ||
      !(typeof aud === "string" ? [aud] : aud).includes(audience) ||
      exp * 1000 <= now ||
      (nbf ?? 0) * 1000 > now
    ) {
      return undefined;
    }
    const { keys } = yield* decodeKeys(
      yield* Effect.tryPromise(() => keysOf(`${iss}/cdn-cgi/access/certs`)),
    );
    const jwk = keys.find((key) => key.kid === header.kid);
    if (jwk === undefined) {
      return undefined;
    }
    const valid = yield* Effect.tryPromise(async () => {
      const key = await crypto.subtle.importKey(
        "jwk",
        { kty: "RSA", n: jwk.n, e: jwk.e },
        RS256,
        false,
        ["verify"],
      );
      return crypto.subtle.verify(
        RS256,
        key,
        signature,
        new TextEncoder().encode(`${headerPart}.${claimsPart}`),
      );
    });
    return valid ? { person: sub } : undefined;
  }).pipe(Effect.orElseSucceed(() => undefined));

/**
 * The Access logout on the application's own host. It ends the Access session and clears the
 * application's cookie at once.
 *
 * @see https://developers.cloudflare.com/cloudflare-one/access-controls/access-settings/session-management/#log-out-as-a-user
 */
const ACCESS_SIGN_OUT = "/cdn-cgi/access/logout";

/**
 * The gate of the Access application `audience`: it lets in a request with a valid
 * `Cf-Access-Jwt-Assertion`, as the person of its `sub`, and signs out with the Access logout.
 */
export const accessTokenGate = (
  audience: Effect.Effect<string>,
  keysOf: (url: string) => Promise<unknown> = (url) =>
    fetch(url).then((response) => response.json()),
) =>
  Gate.of({
    admits: (request) =>
      Effect.gen(function* () {
        return yield* verifyAccessToken(
          request.headers["cf-access-jwt-assertion"],
          yield* audience,
          yield* Clock.currentTimeMillis,
          keysOf,
        );
      }),
    signOut: ACCESS_SIGN_OUT,
  });
