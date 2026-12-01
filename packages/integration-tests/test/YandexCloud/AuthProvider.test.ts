import { describe, expect, it } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as YandexCloud from "@alchemy.run/yandex-cloud";
import {
  YANDEX_CLOUD_AUTH_PROVIDER_NAME,
  YandexCloudAuth,
  type YandexCloudAuthConfig,
  type YandexCloudResolvedCredentials,
} from "@alchemy.run/yandex-cloud/AuthProvider";
import * as folder from "@distilled.cloud/yandex-cloud/resourcemanager_folder";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { AuthProvidersLive, getAuthProvider, presentEnvironment } from "alchemy/Auth/AuthProvider";
import { CredentialsStore } from "alchemy/Auth/Credentials";
import * as Interaction from "alchemy/Interaction";
import * as ConfigProvider from "effect/ConfigProvider";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";

const credentialsStore: CredentialsStore["Service"] = {
  read: () => Effect.succeed(undefined),
  write: () => Effect.void,
  delete: () => Effect.void,
  deleteProfile: () => Effect.void,
  scoped: () => credentialsStore,
};

const testLayer = (env: Record<string, string>) =>
  YandexCloudAuth.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        NodeServices.layer,
        SecureRandom.layerWebCrypto,
        AuthProvidersLive,
        Layer.succeed(CredentialsStore, credentialsStore),
        ConfigProvider.layer(ConfigProvider.fromEnv({ env })),
        Interaction.layerNonInteractive(),
      ),
    ),
  );

const auth = getAuthProvider<YandexCloudAuthConfig, YandexCloudResolvedCredentials>(
  YANDEX_CLOUD_AUTH_PROVIDER_NAME,
);

/** The variables that would override the selected profile, given `env`. */
const environmentOverride = (env: Record<string, string>) =>
  Effect.gen(function* () {
    return yield* presentEnvironment((yield* auth).environment ?? []);
  }).pipe(Effect.provide(testLayer(env)));

/** What CI resolution reads from `env`. */
const readEnvironment = (env: Record<string, string>) =>
  Effect.gen(function* () {
    return yield* (yield* auth).readEnvironment!;
  }).pipe(Effect.provide(testLayer(env)));

const KEY_JSON = JSON.stringify({
  id: "key-id",
  service_account_id: "sa-id",
  private_key: "-----BEGIN PRIVATE KEY-----\nx\n-----END PRIVATE KEY-----\n",
});

describe("environment credentials", { tags: ["unit", "provider:yandex-cloud", "local"] }, () => {
  it.effect("a folder variable alone does not override the profile", () =>
    Effect.gen(function* () {
      expect(yield* environmentOverride({ YC_FOLDER_ID: "f" })).toBeUndefined();
    }),
  );

  it.effect("any one token variable plus the folder overrides the profile", () =>
    Effect.gen(function* () {
      expect(yield* environmentOverride({ YC_OAUTH_TOKEN: "t", YC_FOLDER_ID: "f" })).toEqual([
        "YC_OAUTH_TOKEN",
        "YC_FOLDER_ID",
      ]);
      expect(
        yield* environmentOverride({ YC_SERVICE_ACCOUNT_KEY: KEY_JSON, YC_FOLDER_ID: "f" }),
      ).toEqual(["YC_SERVICE_ACCOUNT_KEY", "YC_FOLDER_ID"]);
    }),
  );

  it.effect("reads the token, folder, cloud and zone", () =>
    Effect.gen(function* () {
      const resolved = yield* readEnvironment({
        YC_SERVICE_ACCOUNT_KEY: KEY_JSON,
        YC_FOLDER_ID: "folder",
        YC_CLOUD_ID: "cloud",
        YC_ZONE: "ru-central1-b",
      });
      expect(resolved.token.type).toBe("serviceAccountKey");
      expect(resolved).toMatchObject({
        folderId: "folder",
        cloudId: "cloud",
        zone: "ru-central1-b",
      });
    }),
  );

  it.effect("defaults the zone to ru-central1-a", () =>
    Effect.gen(function* () {
      const resolved = yield* readEnvironment({ YC_IAM_TOKEN: "t", YC_FOLDER_ID: "folder" });
      expect(resolved.token.type).toBe("iam");
      if (resolved.token.type === "iam") expect(Redacted.value(resolved.token.iamToken)).toBe("t");
      expect(resolved.zone).toBe("ru-central1-a");
    }),
  );

  it.effect("refuses more than one token variable", () =>
    Effect.gen(function* () {
      const error = yield* readEnvironment({
        YC_IAM_TOKEN: "t",
        YC_OAUTH_TOKEN: "o",
        YC_FOLDER_ID: "folder",
      }).pipe(Effect.flip);
      expect(error._tag).toBe("AuthError");
      expect(error.message).toContain("set exactly one of");
    }),
  );
});

const { test } = Test.make({ providers: YandexCloud.providers() });

test.provider(
  "the profile's credentials reach its folder",
  () =>
    Effect.gen(function* () {
      const env = yield* YandexCloud.YandexCloudEnvironment.current;
      const observed = yield* folder.getFolder({ folderId: env.folderId });
      expect(observed.id).toBe(env.folderId);
      expect(observed.status).toBe("ACTIVE");
      if (env.cloudId !== undefined) expect(observed.cloudId).toBe(env.cloudId);
    }),
  { tags: ["provider:yandex-cloud", "live"], timeout: 60_000 },
);
