import * as Railway from "@alchemy.run/railway";
import {
  RAILWAY_AUTH_PROVIDER_NAME,
  RailwayAuth,
  type RailwayAuthConfig,
  type RailwayResolvedCredentials,
} from "@alchemy.run/railway/AuthProvider";
import { describe, expect, it } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import { ConfigError } from "@distilled.cloud/core/errors";
import { Query } from "@distilled.cloud/core/query";
import { DEFAULT_API_BASE_URL, Railway as RailwaySdk } from "@distilled.cloud/railway";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { AuthProvidersLive, getAuthProvider } from "alchemy/Auth/AuthProvider";
import * as Interaction from "alchemy/Interaction";
import * as ConfigProvider from "effect/ConfigProvider";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { MinimumLogLevel } from "effect/References";
import * as Result from "effect/Result";
import { testName } from "../names.ts";
import { railwayApi } from "./limit.ts";

const { test } = Test.make({ limit: railwayApi, providers: Railway.providers() });

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

const verifyLoginSession = Query.fn((code: Redacted.Redacted<string>) =>
  RailwaySdk.loginSessionVerify({ code }),
);

const consumeLoginSession = Query.fn((code: Redacted.Redacted<string>) =>
  RailwaySdk.loginSessionConsume({ code }),
);

const pairingPayload = (url: string) =>
  new URLSearchParams(
    Buffer.from(url.split("?d=")[1]!.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString(
      "utf8",
    ),
  );

const unitTags = ["unit", "provider:railway", "local"];

const authLayer = (env: Record<string, string>) =>
  RailwayAuth.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        NodeServices.layer,
        SecureRandom.layerWebCrypto,
        AuthProvidersLive,
        ConfigProvider.layer(ConfigProvider.fromUnknown(env)),
        Interaction.layerNonInteractive(),
      ),
    ),
  );

const fromEnvironment = (env: Record<string, string>) =>
  Effect.gen(function* () {
    const auth = yield* getAuthProvider<RailwayAuthConfig, RailwayResolvedCredentials>(
      RAILWAY_AUTH_PROVIDER_NAME,
    );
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

describe("Railway login session URL", { tags: unitTags }, () => {
  it("keeps a hostname with reserved characters intact", () => {
    const payload = pairingPayload(
      Railway.loginSessionUrl(Redacted.make("apple-banana"), { hostname: "dev&box=1 #2" }),
    );
    expect(payload.get("hostname")).toEqual("dev&box=1 #2");
    expect(payload.get("wordCode")).toEqual("apple-banana");
  });
});

describe("Railway token variables", { tags: unitTags }, () => {
  it.effect("each variable gives its token kind, normalized URL, and source", () =>
    Effect.gen(function* () {
      expect(yield* fromEnvironment({ RAILWAY_API_TOKEN: "account" })).toEqual({
        token: "account",
        tokenKind: "account",
        apiBaseUrl: DEFAULT_API_BASE_URL,
        source: "RAILWAY_API_TOKEN",
      });
      expect(
        yield* fromEnvironment({
          RAILWAY_TOKEN: "project",
          RAILWAY_API_URL: "https://railway.example.test///",
        }),
      ).toEqual({
        token: "project",
        tokenKind: "project",
        apiBaseUrl: "https://railway.example.test",
        source: "RAILWAY_TOKEN",
      });

      const auth = yield* getAuthProvider<RailwayAuthConfig, RailwayResolvedCredentials>(
        RAILWAY_AUTH_PROVIDER_NAME,
      ).pipe(Effect.provide(authLayer({})));
      expect(auth.environment).toEqual([
        expect.objectContaining({
          name: "RAILWAY_TOKEN",
          alternatives: ["RAILWAY_API_TOKEN"],
          required: true,
          secret: true,
        }),
        expect.objectContaining({
          name: "RAILWAY_API_URL",
          required: false,
        }),
      ]);
    }),
  );

  it.effect(
    "RAILWAY_TOKEN wins over RAILWAY_API_TOKEN and RAILWAY_PROJECT_TOKEN without RAILWAY_TOKEN fails",
    () =>
      Effect.gen(function* () {
        expect(
          yield* fromEnvironment({ RAILWAY_API_TOKEN: "account", RAILWAY_TOKEN: "project" }),
        ).toEqual({
          token: "project",
          tokenKind: "project",
          apiBaseUrl: DEFAULT_API_BASE_URL,
          source: "RAILWAY_TOKEN",
        });
        expect(
          yield* fromEnvironment({ RAILWAY_PROJECT_TOKEN: "legacy", RAILWAY_TOKEN: "project" }),
        ).toEqual({
          token: "project",
          tokenKind: "project",
          apiBaseUrl: DEFAULT_API_BASE_URL,
          source: "RAILWAY_TOKEN",
        });
        expect(
          yield* fromEnvironment({ RAILWAY_TOKEN: "  ", RAILWAY_API_TOKEN: "account" }),
        ).toEqual({
          token: "account",
          tokenKind: "account",
          apiBaseUrl: DEFAULT_API_BASE_URL,
          source: "RAILWAY_API_TOKEN",
        });
        const error = yield* Effect.flip(
          fromEnvironment({ RAILWAY_PROJECT_TOKEN: "legacy", RAILWAY_API_TOKEN: "account" }),
        );
        expect(error._tag).toBe("AuthError");
        expect(error.cause).toBeInstanceOf(ConfigError);
        expect(error.message).toContain("RAILWAY_PROJECT_TOKEN");

        const envMethod = yield* Effect.gen(function* () {
          const auth = yield* getAuthProvider<RailwayAuthConfig, RailwayResolvedCredentials>(
            RAILWAY_AUTH_PROVIDER_NAME,
          );
          const resolved = yield* auth.read("default", Effect.succeed({ method: "env" }));
          yield* auth.login("default", { method: "env" });
          return resolved;
        }).pipe(Effect.provide(authLayer({ RAILWAY_TOKEN: "project" })));
        expect(envMethod.tokenKind).toBe("project");
        expect(envMethod.source.details).toBe("RAILWAY_TOKEN");

        const loginMissing = yield* Effect.gen(function* () {
          const auth = yield* getAuthProvider<RailwayAuthConfig, RailwayResolvedCredentials>(
            RAILWAY_AUTH_PROVIDER_NAME,
          );
          return yield* Effect.flip(auth.login("default", { method: "env" }));
        }).pipe(Effect.provide(authLayer({})));
        expect(loginMissing._tag).toBe("AuthError");
        expect(loginMissing.message).toContain("alchemy profile edit --profile default");
      }),
  );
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
        Railway.cancelLoginSession(code),
      );
      expect(cancelledAgain).toBe(true);

      const verifiedAfter = yield* Railway.provideAnonymousRailway(
        verifyLoginSession(code).pipe(
          Effect.catchTag("RailwayNotFound", () => Effect.succeed(false)),
        ),
      );
      expect(verifiedAfter).toBe(false);

      // A cancelled session no longer exists: consume rejects it with the
      // typed RailwayLoginSessionNotFound (BAD_USER_INPUT "does not exist").
      const consumedAfter = yield* Railway.provideAnonymousRailway(
        Effect.result(consumeLoginSession(code)),
      );
      expect(Result.isFailure(consumedAfter) ? consumedAfter.failure._tag : "consumed").toEqual(
        "RailwayLoginSessionNotFound",
      );

      const polled = yield* Railway.provideAnonymousRailway(
        Effect.result(Railway.pollLoginSessionToken(code)),
      );
      expect(Result.isFailure(polled) ? polled.failure._tag : "token").toEqual(
        "RailwayLoginSessionNotFound",
      );

      yield* stack.destroy();
    }).pipe(logLevel),
  { tags: ["provider:railway", "live"], timeout: 120_000 },
);
