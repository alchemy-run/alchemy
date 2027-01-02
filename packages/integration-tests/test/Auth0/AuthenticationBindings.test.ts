import * as Auth0 from "@alchemy.run/auth0";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as auth0 from "@distilled.cloud/auth0";
import * as Alchemy from "alchemy";
import * as Output from "alchemy/Output";
import * as Clock from "effect/Clock";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import { makeVerifier } from "../../../auth0/src/internal/AuthenticationApi.ts";
import { distilled, runBatch, runScenario, scenarioApplications } from "./bindingBatch.ts";
import AuthenticationAction from "./fixtures/authentication-action.ts";
import { AuthnOtherApi, AuthnTokensApi } from "./fixtures/authentication-apis.ts";
import AuthenticationPublicAction, {
  API_TOKEN_PARAM,
  USER_TOKEN_PARAM,
} from "./fixtures/authentication-public-action.ts";
import { scenarioEmail } from "./fixtures/org-batch.ts";
import { auth0Api, batchExclusive } from "./limit.ts";
import { createScenarioUser, deleteScenarioUser, scenarioPassword } from "./orgBindingBatch.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  limit: auth0Api,
  providers: Auth0.providers(),
});

const tags = ["provider:auth0", "provider:auth0:bindings", "live"];

/** The password-realm grant: a user's access token without a browser. */
const PASSWORD_REALM = "http://auth0.com/oauth/grant-type/password-realm";

/**
 * Two Actions and four applications: the two scenarios', the token
 * Action's identity (the public Action has none), and a regular web
 * application that logs the test's user in with the password-realm grant,
 * creates the user (through its Management API grant: Auth0 creates a user
 * only through an application the connection is enabled for), and mints
 * the token for `AuthnTokensApi` the public Action verifies.
 */
const Stack = Alchemy.Stack(
  "Auth0AuthenticationBindingsFixture",
  { providers: Auth0.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const { api, apps } = yield* scenarioApplications("Authn", [
      "authentication-api",
      "authentication-public",
    ]);
    const tokensApi = yield* AuthnTokensApi;
    const otherApi = yield* AuthnOtherApi;
    const action = yield* AuthenticationAction;
    const publicAction = yield* AuthenticationPublicAction;
    const login = yield* Auth0.Client("AuthnLoginApp", {
      appType: "regular_web",
      grantTypes: [PASSWORD_REALM, "client_credentials"],
    });
    yield* Auth0.ClientGrant("AuthnLoginAppGrant", {
      clientId: login.clientId,
      audience: Output.interpolate`https://${login.domain}/api/v2/`,
      scope: ["create:users"],
    });
    yield* Auth0.ClientGrant("AuthnLoginAppTokensGrant", {
      clientId: login.clientId,
      audience: tokensApi.identifier,
      scope: ["write:things"],
    });
    const connection = yield* Auth0.Connection("AuthnUsers", {
      strategy: "auth0",
      enabledClients: [login.clientId],
    });
    const tokens = apps["authentication-api"];
    const pub = apps["authentication-public"];
    return {
      domain: tokens.domain,
      audience: api.identifier,
      tokens: { clientId: tokens.clientId, clientSecret: tokens.clientSecret },
      public: { clientId: pub.clientId, clientSecret: pub.clientSecret },
      actionId: action.actionId,
      publicActionId: publicAction.actionId,
      tokensAudience: tokensApi.identifier,
      otherAudience: otherApi.identifier,
      login: { clientId: login.clientId, clientSecret: login.clientSecret },
      connection: connection.name,
    };
  }),
);

class TokenEndpointRefused extends Data.TaggedError("TokenEndpointRefused")<{
  readonly status: number;
  readonly error: string;
}> {}

/**
 * Request a token from the tenant's token endpoint and return its access
 * token. A user or grant created a moment ago can be refused once; the
 * retry is bounded. The tenant domain is masked out of an error.
 */
const requestToken = (domain: string, body: Record<string, string>) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const response = yield* client.execute(
      HttpClientRequest.post(`https://${domain}/oauth/token`).pipe(
        HttpClientRequest.bodyJsonUnsafe(body),
      ),
    );
    const json = (yield* response.json) as {
      access_token?: string;
      error?: string;
      error_description?: string;
    };
    if (response.status !== 200 || typeof json.access_token !== "string") {
      return yield* new TokenEndpointRefused({
        status: response.status,
        error: `${json.error}: ${json.error_description}`.split(domain).join("<domain>"),
      });
    }
    return json.access_token;
  }).pipe(
    Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: 5 }),
    Effect.provide(FetchHttpClient.layer),
  );

/** The base64url payload segment of a JWT, decoded. */
const decodePayload = (payload: unknown) =>
  Effect.sync(
    () =>
      JSON.parse(Buffer.from(String(payload), "base64url").toString("utf8")) as Record<
        string,
        unknown
      >,
  );

/** The size and secret names of a deployed Action, as Auth0 holds it. */
const actionCode = (id: string) =>
  Effect.gen(function* () {
    const action = yield* distilled(auth0.getAction({ id }));
    const bytes = yield* Effect.sync(() => new TextEncoder().encode(action.code ?? "").byteLength);
    const secrets = (action.secrets ?? []).map((secret) => secret.name ?? "").sort();
    return { bytes, secrets };
  });

/** The batch's whole life (see `runBatch`). */
const fixture = beforeAll(
  runBatch(
    deploy(Stack),
    (out) =>
      Effect.gen(function* () {
        const code = yield* actionCode(out.actionId);
        const publicCode = yield* actionCode(out.publicActionId);
        const tokensRun = yield* runScenario({
          domain: out.domain,
          audience: out.audience,
          clientId: out.tokens.clientId,
          clientSecret: out.tokens.clientSecret,
        });
        const userId = yield* createScenarioUser({
          domain: out.domain,
          setup: out.login,
          connection: out.connection,
          label: "authn",
          clientId: out.login.clientId,
        });
        const clientSecret = out.login.clientSecret ? Redacted.value(out.login.clientSecret) : "";
        const userToken = yield* requestToken(out.domain, {
          grant_type: PASSWORD_REALM,
          client_id: out.login.clientId,
          client_secret: clientSecret,
          username: scenarioEmail("authn", out.login.clientId),
          password: scenarioPassword(out.login.clientId),
          realm: out.connection,
          scope: "openid profile email",
        });
        const apiToken = yield* requestToken(out.domain, {
          grant_type: "client_credentials",
          client_id: out.login.clientId,
          client_secret: clientSecret,
          audience: out.tokensAudience,
        });
        const publicRun = yield* runScenario({
          domain: out.domain,
          audience: out.audience,
          clientId: out.public.clientId,
          clientSecret: out.public.clientSecret,
          body: { [USER_TOKEN_PARAM]: userToken, [API_TOKEN_PARAM]: apiToken },
        });
        yield* deleteScenarioUser("authn", out.login.clientId);
        return { tokensRun, publicRun, code, publicCode, userId, apiToken };
      }),
    destroy(Stack),
  ),
  { exclusive: batchExclusive, timeout: 240_000 },
);

afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack), {
  exclusive: batchExclusive,
  timeout: 120_000,
});

/** What the token Action's scenario reported. */
const tokens = Effect.gen(function* () {
  const { tokensRun } = yield* fixture;
  expect(tokensRun.error).toBeUndefined();
  return tokensRun.result ?? {};
});

/** What the public Action's scenario reported. */
const publicResult = Effect.gen(function* () {
  const { publicRun } = yield* fixture;
  expect(publicRun.error).toBeUndefined();
  return publicRun.result ?? {};
});

describe("Auth0 Authentication API bindings", { tags }, () => {
  test(
    "both Actions fit Auth0's code limit",
    Effect.gen(function* () {
      const { code, publicCode } = yield* fixture;
      console.log(`AuthnBatchAction: ${code.bytes} bytes`);
      console.log(`AuthnPublicBatchAction: ${publicCode.bytes} bytes`);
      expect(code.bytes).toBeGreaterThan(0);
      expect(code.bytes).toBeLessThanOrEqual(100_000);
      expect(publicCode.bytes).toBeGreaterThan(0);
      expect(publicCode.bytes).toBeLessThanOrEqual(100_000);
    }),
  );

  describe("GetAccessToken", () => {
    test(
      "binds the host's application credentials",
      Effect.gen(function* () {
        const { code } = yield* fixture;
        for (const name of ["AUTH0_CLIENT_ID", "AUTH0_CLIENT_SECRET", "AUTH0_DOMAIN"]) {
          expect(code.secrets).toContain(name);
        }
      }),
    );

    test(
      "mints a client-credentials token for the bound API with the host's identity",
      Effect.gen(function* () {
        const { out } = yield* fixture;
        const run = yield* tokens;
        const claims = yield* decodePayload(run.payload);
        expect(claims.aud).toEqual(out.tokensAudience);
        expect(claims.gty).toEqual("client-credentials");
        expect(typeof claims.azp).toEqual("string");
        // The Action's own application, not the scenario's.
        expect(claims.azp).not.toEqual(out.tokens.clientId);
        expect(claims.sub).toEqual(`${claims.azp}@clients`);
        expect(claims.scope).toEqual("read:things");
      }),
    );

    test(
      "reuses the cached token on the next call",
      Effect.gen(function* () {
        expect((yield* tokens).cached).toEqual(true);
      }),
    );
  });

  describe("VerifyAccessToken", () => {
    test(
      "binds only the tenant domain on a host with no other Auth0 binding",
      Effect.gen(function* () {
        const { publicCode } = yield* fixture;
        expect(publicCode.secrets).toContain("AUTH0_DOMAIN");
        expect(publicCode.secrets).not.toContain("AUTH0_CLIENT_ID");
        expect(publicCode.secrets).not.toContain("AUTH0_CLIENT_SECRET");
      }),
    );

    test(
      "returns the claims of a token for the bound API",
      Effect.gen(function* () {
        const { out } = yield* fixture;
        const run = yield* tokens;
        const claims = yield* decodePayload(run.payload);
        expect(run.verified).toEqual({
          sub: claims.sub,
          aud: out.tokensAudience,
          azp: claims.azp,
          scope: "read:things",
          gty: "client-credentials",
        });
      }),
    );

    test(
      "verifies a token another application got for the API",
      Effect.gen(function* () {
        const { out } = yield* fixture;
        expect((yield* publicResult).verified).toEqual({
          sub: `${out.login.clientId}@clients`,
          aud: out.tokensAudience,
          azp: out.login.clientId,
          scope: "write:things",
        });
      }),
    );

    test(
      "refuses a token whose payload was swapped (signature)",
      Effect.gen(function* () {
        expect((yield* tokens).swappedPayload).toEqual("signature");
      }),
    );

    test(
      "refuses a token for another API (audience)",
      Effect.gen(function* () {
        expect((yield* tokens).otherAudience).toEqual("audience");
      }),
    );

    test(
      "refuses a token signed with a key the tenant doesn't have (unknownKey)",
      Effect.gen(function* () {
        expect((yield* tokens).unknownKey).toEqual("unknownKey");
      }),
    );

    test(
      "refuses an HS256 token (algorithm), a non-JWT (malformed) and a user's /userinfo token",
      Effect.gen(function* () {
        const run = yield* tokens;
        expect(run.algorithm).toEqual("algorithm");
        expect(run.malformed).toEqual("malformed");
        expect((yield* publicResult).userToken).not.toEqual("ok");
      }),
    );
  });

  // Outside a host, so the test can move the clock and count requests: the
  // token, the JWKS and the HTTP client are the tenant's own.
  describe("VerifyAccessToken's key cache", () => {
    test(
      "fetches the tenant's keys once, and again after 10 minutes",
      Effect.gen(function* () {
        const { out, apiToken } = yield* fixture;
        const fetched = yield* Ref.make(0);
        const offset = yield* Ref.make(0);
        const live = yield* HttpClient.HttpClient;
        const counting = live.pipe(
          HttpClient.tapRequest((request) =>
            request.url.endsWith("/.well-known/jwks.json")
              ? Ref.update(fetched, (count) => count + 1)
              : Effect.void,
          ),
        );
        const clock = yield* Clock.Clock;
        const ahead: Clock.Clock = {
          currentTimeMillisUnsafe: () => clock.currentTimeMillisUnsafe() + Ref.getUnsafe(offset),
          currentTimeMillis: Effect.all([clock.currentTimeMillis, Ref.get(offset)]).pipe(
            Effect.map(([millis, by]) => millis + by),
          ),
          currentTimeNanosUnsafe: () => clock.currentTimeNanosUnsafe(),
          currentTimeNanos: clock.currentTimeNanos,
          monotonicTimeNanosUnsafe: () => clock.monotonicTimeNanosUnsafe(),
          monotonicTimeNanos: clock.monotonicTimeNanos,
          sleep: (duration) => clock.sleep(duration),
        };
        const verify = yield* makeVerifier({
          audience: Effect.succeed(out.tokensAudience),
          issuer: `https://${out.domain}/`,
          clockToleranceSeconds: 5,
        }).pipe(Effect.provideService(HttpClient.HttpClient, counting));
        const check = verify(apiToken).pipe(Effect.provideService(Clock.Clock, ahead));
        yield* check;
        yield* check;
        expect(yield* Ref.get(fetched)).toEqual(1);
        yield* Ref.set(offset, 11 * 60_000);
        yield* check;
        expect(yield* Ref.get(fetched)).toEqual(2);
      }).pipe(Effect.provide(FetchHttpClient.layer)),
    );
  });

  describe("GetUserInfo", () => {
    test(
      "reads the profile of the user whose access token it is given",
      Effect.gen(function* () {
        const { out, userId } = yield* fixture;
        expect((yield* publicResult).userInfo).toEqual({
          sub: userId,
          email: scenarioEmail("authn", out.login.clientId),
        });
      }),
    );

    test(
      "an invalid access token answers UserInfoUnauthorized",
      Effect.gen(function* () {
        expect((yield* publicResult).userInfoInvalidToken).toEqual("Auth0.UserInfoUnauthorized");
      }),
    );
  });
});
