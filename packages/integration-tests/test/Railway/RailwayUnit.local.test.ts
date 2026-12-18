import { RAILWAY_AUTH_PROVIDER_NAME, RailwayAuth } from "@alchemy.run/railway/AuthProvider";
import type {
  RailwayAuthConfig,
  RailwayResolvedCredentials,
} from "@alchemy.run/railway/AuthProvider";
import { loginSessionUrl } from "@alchemy.run/railway/LoginSession";
import { describe, expect, it } from "@alchemy.run/test";
import { ConfigError } from "@distilled.cloud/core/errors";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { AuthProviders, getAuthProvider } from "alchemy/Auth/AuthProvider";
import * as Interaction from "alchemy/Interaction";
import * as ConfigProvider from "effect/ConfigProvider";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";

const unitTags = ["unit", "provider:railway", "local"];

const authLayer = (env: Record<string, string>) =>
  RailwayAuth.pipe(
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
      source: credentials.source.details,
    };
  }).pipe(Effect.provide(authLayer(env)));

describe("Railway token variables", { tags: unitTags }, () => {
  it.effect("each variable gives its token kind and names itself as the source", () =>
    Effect.gen(function* () {
      expect(yield* fromEnvironment({ RAILWAY_API_TOKEN: "account" })).toEqual({
        token: "account",
        tokenKind: "account",
        source: "RAILWAY_API_TOKEN",
      });
      expect(yield* fromEnvironment({ RAILWAY_TOKEN: "project" })).toEqual({
        token: "project",
        tokenKind: "project",
        source: "RAILWAY_TOKEN",
      });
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
          source: "RAILWAY_TOKEN",
        });
        expect(
          yield* fromEnvironment({ RAILWAY_PROJECT_TOKEN: "legacy", RAILWAY_TOKEN: "project" }),
        ).toEqual({
          token: "project",
          tokenKind: "project",
          source: "RAILWAY_TOKEN",
        });
        expect(
          yield* fromEnvironment({ RAILWAY_TOKEN: "  ", RAILWAY_API_TOKEN: "account" }),
        ).toEqual({
          token: "account",
          tokenKind: "account",
          source: "RAILWAY_API_TOKEN",
        });
        const error = yield* Effect.flip(
          fromEnvironment({ RAILWAY_PROJECT_TOKEN: "legacy", RAILWAY_API_TOKEN: "account" }),
        );
        expect(error._tag).toBe("AuthError");
        expect(error.cause).toBeInstanceOf(ConfigError);
        expect(error.message).toContain("RAILWAY_PROJECT_TOKEN");
      }),
  );
});

const pairingPayload = (url: string) =>
  new URLSearchParams(
    Buffer.from(url.split("?d=")[1]!.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString(
      "utf8",
    ),
  );

describe("Railway login session URL", { tags: unitTags }, () => {
  it("keeps a hostname with reserved characters intact", () => {
    const payload = pairingPayload(
      loginSessionUrl(Redacted.make("apple-banana"), { hostname: "dev&box=1 #2" }),
    );
    expect(payload.get("hostname")).toEqual("dev&box=1 #2");
    expect(payload.get("wordCode")).toEqual("apple-banana");
  });
});
