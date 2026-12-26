import * as AWS from "@alchemy.run/aws";
import { ApiKeyCredentialProvider } from "@alchemy.run/aws/BedrockAgentCore";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as control from "@distilled.cloud/aws/bedrock-agentcore-control";
import * as secrets from "@distilled.cloud/aws/secrets-manager";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";

const { test } = Test.make({ providers: AWS.providers() });

const text = (value: string | Redacted.Redacted<string> | undefined) =>
  value === undefined ? undefined : Redacted.isRedacted(value) ? Redacted.value(value) : value;

// An ungated probe: the typed tag the read and delete paths depend on.
test.provider(
  "getApiKeyCredentialProvider on a nonexistent name fails with ResourceNotFoundException",
  () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        control.getApiKeyCredentialProvider({ name: "alchemy_nonexistent_probe_0000" }),
      );
      expect(error._tag).toBe("ResourceNotFoundException");
    }),
  { tags: ["provider:aws", "provider:aws:bedrockagentcore", "live"] },
);

test.provider(
  "an API key is kept by AgentCore Identity: stored, changed in place, and deleted",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const program = (apiKey: string) =>
        Effect.gen(function* () {
          return yield* ApiKeyCredentialProvider("Key", {
            apiKey: Redacted.make(apiKey),
            tags: { fixture: "api-key" },
          });
        });

      // What the service keeps, read where it keeps it.
      const stored = (secretArn: string) =>
        Effect.map(secrets.getSecretValue({ SecretId: secretArn }), (secret) =>
          text(secret.SecretString),
        );

      const first = yield* stack.deploy(program("alchemy-test-key-one"));
      expect(first.credentialProviderArn).toContain("/apikeycredentialprovider/");
      const observed = yield* control.getApiKeyCredentialProvider({ name: first.name });
      expect(observed.credentialProviderArn).toBe(first.credentialProviderArn);
      expect(yield* stored(first.apiKeySecretArn)).toContain("alchemy-test-key-one");

      // The same key again changes nothing.
      const unchanged = yield* stack.plan(program("alchemy-test-key-one"));
      expect(unchanged.resources.Key?.action).toBe("noop");

      // Another key is stored on the same provider.
      const second = yield* stack.deploy(program("alchemy-test-key-two"));
      expect(second.credentialProviderArn).toBe(first.credentialProviderArn);
      expect(second.apiKeyHash).not.toBe(first.apiKeyHash);
      expect(yield* stored(second.apiKeySecretArn)).toContain("alchemy-test-key-two");

      yield* stack.destroy();
      const gone = yield* Effect.flip(control.getApiKeyCredentialProvider({ name: first.name }));
      expect(gone._tag).toBe("ResourceNotFoundException");
    }),
  { timeout: 180_000, tags: ["provider:aws", "provider:aws:bedrockagentcore", "live"] },
);
