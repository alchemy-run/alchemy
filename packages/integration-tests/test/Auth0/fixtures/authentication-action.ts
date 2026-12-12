import * as Auth0 from "@alchemy.run/auth0";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { AuthnOtherApi, AuthnTokensApi, verdict } from "./authentication-apis.ts";
import { dispatch } from "./scenario.ts";

const base64Url = (text: string) =>
  btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/**
 * Token minting and verification on one Action, whose host has its own
 * application (and client grants on both APIs, no Management API grant).
 * `authentication-api` gets client-credentials tokens for two APIs with the
 * Action's identity and verifies them: the right API, a token for the
 * other API, and forged tokens (a swapped payload, an unknown key,
 * `HS256`, not a JWT).
 *
 * It reports the first token's payload segment (never its signature, so
 * the token can't be replayed) for the test to decode on its own.
 */
export default class AuthenticationAction extends Auth0.Action<AuthenticationAction>()(
  "AuthnBatchAction",
  { main: import.meta.url, trigger: "credentials-exchange" },
  Effect.gen(function* () {
    const getToken = yield* Auth0.GetAccessToken(AuthnTokensApi, { scopes: ["read:things"] });
    const getOtherToken = yield* Auth0.GetAccessToken(AuthnOtherApi, { scopes: ["read:other"] });
    const verify = yield* Auth0.VerifyAccessToken(AuthnTokensApi);

    return {
      onExecuteCredentialsExchange: dispatch({
        "authentication-api": () =>
          Effect.gen(function* () {
            const token = Redacted.value(yield* getToken());
            const again = Redacted.value(yield* getToken());
            const other = Redacted.value(yield* getOtherToken());
            const [header = "", payload = "", signature = ""] = token.split(".");
            const otherPayload = other.split(".")[1] ?? "";
            const claims = yield* verify(token);
            const forged = (forgedHeader: object) =>
              `${base64Url(JSON.stringify(forgedHeader))}.${payload}.${signature}`;
            return {
              payload,
              cached: again === token,
              verified: {
                sub: claims.sub,
                aud: claims.aud,
                azp: claims.azp,
                scope: claims.scope,
                gty: claims.gty,
              },
              swappedPayload: yield* verdict(verify(`${header}.${otherPayload}.${signature}`)),
              otherAudience: yield* verdict(verify(other)),
              unknownKey: yield* verdict(
                verify(forged({ alg: "RS256", typ: "JWT", kid: "alchemy-unknown-kid" })),
              ),
              algorithm: yield* verdict(verify(forged({ alg: "HS256", typ: "JWT" }))),
              malformed: yield* verdict(verify("not-a-jwt")),
            };
          }),
      }),
    };
  }).pipe(Effect.provide(Layer.mergeAll(Auth0.GetAccessTokenHttp, Auth0.VerifyAccessTokenHttp))),
) {}
