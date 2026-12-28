import * as Railway from "@alchemy.run/railway";
import { describe, expect, it } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import { ConfigError } from "@distilled.cloud/core/errors";
import { Query } from "@distilled.cloud/core/query";
import {
  CredentialsFromApiToken,
  CredentialsFromProjectToken,
  Railway as RailwaySdk,
} from "@distilled.cloud/railway";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { AuthProviders, getAuthProvider, presentEnvironment } from "alchemy/Auth/AuthProvider";
import * as Interaction from "alchemy/Interaction";
import * as Config from "effect/Config";
import * as ConfigProvider from "effect/ConfigProvider";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import { MinimumLogLevel } from "effect/References";
import * as Result from "effect/Result";
import { testName } from "../names.ts";
import { railwayApi } from "./limit.ts";

const { test } = Test.make({ limit: railwayApi, providers: Railway.providers() });

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

const unitTags = ["unit", "provider:railway", "local"];

const verifyLoginSession = Query.fn((code: Railway.LoginSessionCode) =>
  RailwaySdk.loginSessionVerify({ code }),
);

const consumeLoginSession = Query.fn((code: Railway.LoginSessionCode) =>
  RailwaySdk.loginSessionConsume({ code }),
);

const pairingPayload = (url: string) =>
  new URLSearchParams(
    Buffer.from(url.split("?d=")[1]!.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString(
      "utf8",
    ),
  );

const authLayer = (env: Record<string, string>) =>
  Railway.RailwayAuth.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        NodeServices.layer,
        SecureRandom.layerWebCrypto,
        Layer.succeed(AuthProviders, {}),
        ConfigProvider.layer(ConfigProvider.fromUnknown(env)),
        Interaction.layerNonInteractive(),
      ),
    ),
  );

const getRailwayAuth = getAuthProvider<
  Railway.RailwayAuthConfig,
  Railway.RailwayResolvedCredentials
>(Railway.RAILWAY_AUTH_PROVIDER_NAME);

const fromEnvironment = (env: Record<string, string>) =>
  Effect.gen(function* () {
    const auth = yield* getRailwayAuth;
    if (auth.readEnvironment === undefined) {
      return yield* Effect.die("Railway does not expose CI environment credentials");
    }
    const credentials = yield* auth.readEnvironment;
    return {
      token: Redacted.value(credentials.token),
      tokenKind: credentials.tokenKind,
      apiBaseUrl: credentials.apiBaseUrl,
      source: credentials.source.details,
    };
  }).pipe(Effect.provide(authLayer(env)));

const presentInEnvironment = (env: Record<string, string>) =>
  Effect.gen(function* () {
    const auth = yield* getRailwayAuth;
    return yield* presentEnvironment(auth.environment);
  }).pipe(Effect.provide(authLayer(env)));

describe("Railway token variables", { tags: unitTags }, () => {
  it.effect("each variable gives its token kind and names itself as the source", () =>
    Effect.gen(function* () {
      expect(yield* fromEnvironment({ RAILWAY_API_TOKEN: "account" })).toEqual({
        token: "account",
        tokenKind: "account",
        apiBaseUrl: Railway.DEFAULT_API_BASE_URL,
        source: "RAILWAY_API_TOKEN",
      });
      expect(
        yield* fromEnvironment({
          RAILWAY_TOKEN: "project",
          RAILWAY_API_URL: " https://custom.railway.example/// ",
        }),
      ).toEqual({
        token: "project",
        tokenKind: "project",
        apiBaseUrl: "https://custom.railway.example",
        source: "RAILWAY_TOKEN",
      });
    }),
  );

  it.effect(
    "RAILWAY_TOKEN wins over RAILWAY_API_TOKEN, empty values are unset, and missing tokens fail",
    () =>
      Effect.gen(function* () {
        expect(
          yield* fromEnvironment({ RAILWAY_API_TOKEN: "account", RAILWAY_TOKEN: "project" }),
        ).toEqual({
          token: "project",
          tokenKind: "project",
          apiBaseUrl: Railway.DEFAULT_API_BASE_URL,
          source: "RAILWAY_TOKEN",
        });
        expect(
          yield* presentInEnvironment({ RAILWAY_API_TOKEN: "account", RAILWAY_TOKEN: "project" }),
        ).toEqual(["RAILWAY_TOKEN"]);
        expect(
          yield* presentInEnvironment({ RAILWAY_API_TOKEN: "account", RAILWAY_TOKEN: "" }),
        ).toEqual(["RAILWAY_API_TOKEN"]);
        expect(yield* presentInEnvironment({})).toBeUndefined();
        expect(yield* fromEnvironment({ RAILWAY_API_TOKEN: "account", RAILWAY_TOKEN: "" })).toEqual(
          {
            token: "account",
            tokenKind: "account",
            apiBaseUrl: Railway.DEFAULT_API_BASE_URL,
            source: "RAILWAY_API_TOKEN",
          },
        );
        const emptyError = yield* Effect.flip(fromEnvironment({ RAILWAY_API_TOKEN: "" }));
        expect(emptyError._tag).toBe("AuthError");
        expect(emptyError.cause).toBeInstanceOf(ConfigError);

        const error = yield* Effect.flip(fromEnvironment({}));
        expect(error._tag).toBe("AuthError");
        expect(error.cause).toBeInstanceOf(ConfigError);
      }),
  );

  it.effect("env profile method reads credentials and validates login without double prefix", () =>
    Effect.gen(function* () {
      const resolved = yield* Effect.gen(function* () {
        const auth = yield* getRailwayAuth;
        const creds = yield* auth.read(
          "default",
          Effect.succeed({ method: "env" as const }),
          () => Effect.void,
        );
        yield* auth.login("default", { method: "env" });
        return {
          token: Redacted.value(creds.token),
          tokenKind: creds.tokenKind,
          source: creds.source.details,
        };
      }).pipe(Effect.provide(authLayer({ RAILWAY_TOKEN: "project" })));
      expect(resolved).toEqual({
        token: "project",
        tokenKind: "project",
        source: "RAILWAY_TOKEN",
      });

      const missingLogin = yield* Effect.flip(
        Effect.gen(function* () {
          const auth = yield* getRailwayAuth;
          return yield* auth.login("default", { method: "env" });
        }).pipe(Effect.provide(authLayer({}))),
      );
      expect(missingLogin._tag).toBe("AuthError");
      expect(missingLogin.message).toContain("Railway credentials not found");
      expect(missingLogin.message).not.toContain("Railway: Railway");
    }),
  );
});

describe("Railway login session URL", { tags: unitTags }, () => {
  it("keeps a hostname with reserved characters intact", () => {
    const payload = pairingPayload(
      Railway.loginSessionUrl(Redacted.make("apple-banana"), { hostname: "dev&box=1 #2" }),
    );
    expect(payload.get("hostname")).toEqual("dev&box=1 #2");
    expect(payload.get("wordCode")).toEqual("apple-banana");
  });
});

test.provider(
  "create, verify, and cancel a login session",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const code = yield* Railway.provideAnonymousRailway(Railway.createLoginSession());
      // The pairing code is a credential until the session is consumed.
      expect(Redacted.isRedacted(code)).toBe(true);
      expect(Redacted.value(code).length).toBeGreaterThan(0);

      const hostname = testName("alchemy-test");
      const url = Railway.loginSessionUrl(code, { hostname });
      expect(url.startsWith("https://railway.com/cli-login?d=")).toBe(true);
      const payload = pairingPayload(url);
      expect(payload.get("wordCode")).toEqual(Redacted.value(code));
      expect(payload.get("hostname")).toEqual(hostname);

      const verified = yield* Railway.provideAnonymousRailway(
        verifyLoginSession(code).pipe(
          Effect.catchTag("RailwayNotFound", () => Effect.succeed(false)),
        ),
      );
      // Verify is a liveness check: true while the pairing session exists,
      // even before the user authorizes in the browser.
      expect(verified).toBe(true);

      const beforeAuth = yield* Railway.provideAnonymousRailway(
        consumeLoginSession(code).pipe(
          Effect.catchTag("RailwayNotFound", () => Effect.succeed(null)),
        ),
      );
      expect(beforeAuth).toBeNull();

      const cancelled = yield* Railway.provideAnonymousRailway(Railway.cancelLoginSession(code));
      expect(cancelled).toBe(true);

      const cancelledAgain = yield* Railway.provideAnonymousRailway(
        Railway.cancelLoginSession(code).pipe(
          Effect.catchTag("RailwayNotFound", () => Effect.succeed(false)),
        ),
      );
      expect(typeof cancelledAgain).toBe("boolean");

      const verifiedAfter = yield* Railway.provideAnonymousRailway(
        verifyLoginSession(code).pipe(
          Effect.catchTag("RailwayNotFound", () => Effect.succeed(false)),
        ),
      );
      expect(verifiedAfter).toBe(false);

      // A cancelled session no longer exists: consume rejects it with the
      // typed RailwayLoginSessionNotFound (BAD_USER_INPUT "does not exist").
      const polled = yield* Effect.result(
        Railway.provideAnonymousRailway(Railway.pollLoginSessionToken(code)),
      );
      expect(Result.isFailure(polled) ? polled.failure._tag : "token").toEqual(
        "RailwayLoginSessionNotFound",
      );

      yield* stack.destroy();
    }).pipe(logLevel),
  { tags: ["provider:railway", "live"], timeout: 120_000 },
);

test.provider(
  "resolveWorkspace resolves the live workspace and rejects invalid or project tokens",
  () =>
    Effect.gen(function* () {
      const workspace = yield* Railway.resolveWorkspace();
      expect(workspace.id.length).toBeGreaterThan(0);

      const envWith = (creds: Layer.Layer<Railway.Credentials>) =>
        Railway.RailwayEnvironment.current.pipe(
          Effect.provide(
            Railway.fromCredentials().pipe(
              Layer.provide(Layer.mergeAll(creds, FetchHttpClient.layer)),
            ),
          ),
        );

      const rejected = yield* Effect.flip(
        envWith(CredentialsFromApiToken({ token: Redacted.make("invalid-railway-token") })),
      );
      expect(rejected._tag).toBe("Railway.WorkspaceNotFound");
      expect(rejected.message).toContain("Authorization: Bearer");
      expect(rejected.message).toContain("RAILWAY_TOKEN");

      const scoped = yield* Effect.flip(
        envWith(CredentialsFromProjectToken({ token: Redacted.make("invalid-project-token") })),
      );
      expect(scoped._tag).toBe("Railway.WorkspaceScopeRequired");
      expect(scoped.message).toContain("account or workspace token");
      expect(scoped.message).toContain("RAILWAY_TOKEN");

      const lookupFailed = yield* Effect.flip(
        envWith(
          CredentialsFromApiToken({
            token: Redacted.make("invalid-railway-token"),
            apiBaseUrl: "http://127.0.0.1:1",
          }),
        ),
      );
      expect(lookupFailed._tag).toBe("Railway.WorkspaceLookupFailed");
      expect(lookupFailed.message).toContain("could not look up the workspace");

      const testProjectToken = yield* Config.option(Config.Redacted("RAILWAY_TEST_PROJECT_TOKEN"));
      if (Option.isSome(testProjectToken) && Redacted.value(testProjectToken.value).length > 0) {
        const realProjectScope = yield* Effect.flip(
          envWith(CredentialsFromProjectToken({ token: testProjectToken.value })),
        );
        expect(realProjectScope._tag).toBe("Railway.WorkspaceScopeRequired");
        expect(realProjectScope.message).toMatch(/project "[^"]+", environment "[^"]+"/);
        expect(realProjectScope.message).toContain("RAILWAY_TOKEN");

        const projectAsAccount = yield* Effect.flip(
          envWith(CredentialsFromApiToken({ token: testProjectToken.value })),
        );
        expect(projectAsAccount._tag).toBe("Railway.WorkspaceNotFound");
        expect(projectAsAccount.message).toContain("is a project token");
        expect(projectAsAccount.message).toMatch(/project "[^"]+", environment "[^"]+"/);
      }
    }).pipe(logLevel),
  { tags: ["provider:railway", "live"], timeout: 120_000 },
);
