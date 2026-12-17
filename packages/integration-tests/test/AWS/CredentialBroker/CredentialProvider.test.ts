import * as AWS from "@alchemy.run/aws";
import { CredentialProvider, CredentialProviderPool } from "@alchemy.run/aws/CredentialBroker";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as credentialbroker from "@distilled.cloud/aws/credentialbroker";
import * as control from "@distilled.cloud/aws/credentialbroker-control";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";

const { test } = Test.make({ providers: AWS.providers() });

const tags = ["provider:aws", "provider:aws:credentialbroker", "live"];

class StillExists extends Data.TaggedError("StillExists")<{ readonly resource: string }> {}

const assertPoolGone = (credentialProviderPoolIdentifier: string) =>
  control.getCredentialProviderPool({ credentialProviderPoolIdentifier }).pipe(
    Effect.flatMap(() => Effect.fail(new StillExists({ resource: "pool" }))),
    Effect.catchTag("ResourceNotFoundException", () => Effect.void),
    Effect.retry({
      while: (error) => error._tag === "StillExists",
      schedule: Schedule.spaced("3 seconds"),
      times: 20,
    }),
  );

const assertProviderGone = (pool: string, provider: string) =>
  control
    .getCredentialProvider({
      credentialProviderPoolIdentifier: pool,
      credentialProviderIdentifier: provider,
    })
    .pipe(
      Effect.flatMap(() => Effect.fail(new StillExists({ resource: "provider" }))),
      Effect.catchTag("ResourceNotFoundException", () => Effect.void),
      Effect.retry({
        while: (error) => error._tag === "StillExists",
        schedule: Schedule.spaced("3 seconds"),
        times: 20,
      }),
    );

const readApiKey = (credentialProviderArn: string) =>
  credentialbroker
    .getApiKey({ credentialProviderArn })
    .pipe(
      Effect.map(({ apiKey }) => (Redacted.isRedacted(apiKey) ? Redacted.value(apiKey) : apiKey)),
    );

// The provider's read and delete paths depend on this tag.
test.provider(
  "a missing pool and a missing provider fail with ResourceNotFoundException",
  () =>
    Effect.gen(function* () {
      const pool = yield* Effect.flip(
        control.getCredentialProviderPool({
          credentialProviderPoolIdentifier: "alchemynonexistentprobe",
        }),
      );
      expect(pool._tag).toBe("ResourceNotFoundException");
      const provider = yield* Effect.flip(
        control.getCredentialProvider({
          credentialProviderPoolIdentifier: "alchemynonexistentprobe",
          credentialProviderIdentifier: "probe",
        }),
      );
      expect(provider._tag).toBe("ResourceNotFoundException");
    }),
  { tags },
);

test.provider(
  "create a pool and an API key provider, rotate the key, retag, destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const program = (apiKey: string, fixture: string) =>
        Effect.gen(function* () {
          const pool = yield* CredentialProviderPool("Pool", { tags: { fixture } });
          const provider = yield* CredentialProvider("ApiKey", {
            credentialProviderPoolId: pool.credentialProviderPoolId,
            apiKey: Redacted.make(apiKey),
            tags: { fixture },
          });
          return { pool, provider };
        });

      const { pool, provider } = yield* stack.deploy(program("alchemy-cb-key-1", "one"));
      expect(pool.status).toBe("READY");
      expect(pool.credentialProviderPoolArn).toContain(
        `:credentialproviderpool/${pool.credentialProviderPoolId}`,
      );
      expect(pool.kmsKeyIdentifier).toBeUndefined();
      expect(provider.status).toBe("READY");
      expect(provider.providerType).toBe("API_KEY");
      expect(provider.credentialProviderPoolId).toBe(pool.credentialProviderPoolId);
      expect(provider.secretArns).toHaveLength(1);
      expect(provider.secretArns[0]).toContain(":secretsmanager:");
      expect(provider.callbackUrls).toEqual([]);

      const observedPool = yield* control.getCredentialProviderPool({
        credentialProviderPoolIdentifier: pool.credentialProviderPoolId,
      });
      expect(observedPool.status).toBe("READY");
      expect(observedPool.name).toBe(pool.name);
      const poolTags = yield* control.listTagsForResource({
        resourceArn: pool.credentialProviderPoolArn,
      });
      expect(poolTags.tags.fixture).toBe("one");
      expect(poolTags.tags["alchemy::id"]).toBe("Pool");

      const observed = yield* control.getCredentialProvider({
        credentialProviderPoolIdentifier: pool.credentialProviderPoolId,
        credentialProviderIdentifier: provider.credentialProviderId,
      });
      expect(observed.status).toBe("READY");
      expect(observed.name).toBe(provider.name);
      const providerTags = yield* control.listTagsForResource({
        resourceArn: provider.credentialProviderArn,
      });
      expect(providerTags.tags.fixture).toBe("one");
      expect(providerTags.tags["alchemy::id"]).toBe("ApiKey");
      expect(yield* readApiKey(provider.credentialProviderArn)).toBe("alchemy-cb-key-1");

      // An unchanged program plans nothing.
      const unchanged = yield* stack.plan(program("alchemy-cb-key-1", "one"));
      expect(unchanged.resources.Pool?.action).toBe("noop");
      expect(unchanged.resources.ApiKey?.action).toBe("noop");

      // A new key and new tags update both in place.
      const updated = yield* stack.deploy(program("alchemy-cb-key-2", "two"));
      expect(updated.pool.credentialProviderPoolId).toBe(pool.credentialProviderPoolId);
      expect(updated.provider.credentialProviderId).toBe(provider.credentialProviderId);
      expect(yield* readApiKey(provider.credentialProviderArn)).toBe("alchemy-cb-key-2");
      const retaggedPool = yield* control.listTagsForResource({
        resourceArn: pool.credentialProviderPoolArn,
      });
      expect(retaggedPool.tags.fixture).toBe("two");
      const retagged = yield* control.listTagsForResource({
        resourceArn: provider.credentialProviderArn,
      });
      expect(retagged.tags.fixture).toBe("two");

      yield* stack.destroy();
      yield* assertProviderGone(pool.credentialProviderPoolId, provider.credentialProviderId);
      yield* assertPoolGone(pool.credentialProviderPoolId);
    }),
  { tags, timeout: 300_000 },
);

test.provider(
  "encrypt a pool with a KMS key, rename it, reference an owned secret, replace on a type change",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      // An explicit name is unique per user and worktree, and the same on every run.
      const explicitName = `cb-${stack.stage}-renamed`.replaceAll(/[^a-zA-Z0-9-]/g, "-");

      const program = (options: {
        poolName?: string;
        encrypt: boolean;
        provider: "secret" | "oauth" | "oauth-updated";
      }) =>
        Effect.gen(function* () {
          const key = yield* AWS.KMS.Key("PoolKey", { deletionWindow: "7 days" });
          const secret = yield* AWS.SecretsManager.Secret("OwnedKey", {
            secretString: Redacted.make(JSON.stringify({ apiKey: "alchemy-cb-owned-key" })),
          });
          const pool = yield* CredentialProviderPool("Pool", {
            name: options.poolName,
            kmsKeyIdentifier: options.encrypt ? key.keyArn : undefined,
          });
          const provider = yield* CredentialProvider("Provider", {
            credentialProviderPoolId: pool.credentialProviderPoolId,
            ...(options.provider === "secret"
              ? { apiKeySecret: { secretId: secret.secretArn, jsonKey: "apiKey" } }
              : {
                  oauth: {
                    allowedGrantTypes: ["CLIENT_CREDENTIALS"],
                    allowedSessionBindingUrls:
                      options.provider === "oauth-updated"
                        ? ["https://app.example.com/oauth/complete"]
                        : undefined,
                    vendorConfigurationInput: {
                      customConfiguration: {
                        oauthDiscovery: {
                          authorizationServerMetadata: {
                            issuer: "https://auth.example.com",
                            tokenEndpoint: "https://auth.example.com/oauth2/token",
                            authorizationEndpoint: "https://auth.example.com/oauth2/authorize",
                          },
                        },
                        clientAuthenticationConfiguration: {
                          clientId: "alchemy-cb-fixture-client",
                          clientSecret: {
                            clientSecret: Redacted.make("alchemy-cb-fixture-client-secret"),
                          },
                        },
                      },
                    },
                  },
                }),
          });
          return { key, secret, pool, provider };
        });

      const created = yield* stack.deploy(program({ encrypt: true, provider: "secret" }));
      expect(created.pool.kmsKeyIdentifier).toBe(created.key.keyArn);
      expect(created.provider.providerType).toBe("API_KEY");
      // The provider reads the secret it was pointed at, and owns none of its own.
      expect(created.provider.secretArns).toEqual([created.secret.secretArn]);
      expect(yield* readApiKey(created.provider.credentialProviderArn)).toBe(
        "alchemy-cb-owned-key",
      );
      const encrypted = yield* control.getCredentialProviderPool({
        credentialProviderPoolIdentifier: created.pool.credentialProviderPoolId,
      });
      expect(encrypted.encryptionConfiguration?.customerManaged?.kmsKeyIdentifier).toBe(
        created.key.keyArn,
      );

      // A rename and a move back to the service-owned key keep the pool.
      const renamed = yield* stack.deploy(
        program({ poolName: explicitName, encrypt: false, provider: "secret" }),
      );
      expect(renamed.pool.credentialProviderPoolId).toBe(created.pool.credentialProviderPoolId);
      expect(renamed.pool.name).toBe(explicitName);
      expect(renamed.pool.kmsKeyIdentifier).toBeUndefined();
      expect(renamed.provider.credentialProviderId).toBe(created.provider.credentialProviderId);
      const observedRenamed = yield* control.getCredentialProviderPool({
        credentialProviderPoolIdentifier: created.pool.credentialProviderPoolId,
      });
      expect(observedRenamed.name).toBe(explicitName);
      expect(observedRenamed.encryptionConfiguration?.customerManaged).toBeUndefined();

      // A provider keeps its type for life: API key to OAuth is a replacement.
      const plan = yield* stack.plan(
        program({ poolName: explicitName, encrypt: false, provider: "oauth" }),
      );
      expect(plan.resources.Provider?.action).toBe("replace");
      const replaced = yield* stack.deploy(
        program({ poolName: explicitName, encrypt: false, provider: "oauth" }),
      );
      expect(replaced.provider.credentialProviderId).not.toBe(
        created.provider.credentialProviderId,
      );
      expect(replaced.provider.providerType).toBe("OAUTH");
      yield* assertProviderGone(
        created.pool.credentialProviderPoolId,
        created.provider.credentialProviderId,
      );

      // An OAuth setting updates the provider in place.
      const updated = yield* stack.deploy(
        program({ poolName: explicitName, encrypt: false, provider: "oauth-updated" }),
      );
      expect(updated.provider.credentialProviderId).toBe(replaced.provider.credentialProviderId);
      const observedOAuth = yield* control.getCredentialProvider({
        credentialProviderPoolIdentifier: created.pool.credentialProviderPoolId,
        credentialProviderIdentifier: updated.provider.credentialProviderId,
      });
      expect(
        observedOAuth.providerConfiguration?.oauthConfiguration?.allowedSessionBindingUrls,
      ).toEqual(["https://app.example.com/oauth/complete"]);
      const settled = yield* stack.plan(
        program({ poolName: explicitName, encrypt: false, provider: "oauth-updated" }),
      );
      expect(settled.resources.Provider?.action).toBe("noop");
      expect(settled.resources.Pool?.action).toBe("noop");

      yield* stack.destroy();
      yield* assertProviderGone(
        created.pool.credentialProviderPoolId,
        updated.provider.credentialProviderId,
      );
      yield* assertPoolGone(created.pool.credentialProviderPoolId);
    }),
  { tags: [...tags, "provider:aws:kms", "provider:aws:secretsmanager"], timeout: 300_000 },
);
