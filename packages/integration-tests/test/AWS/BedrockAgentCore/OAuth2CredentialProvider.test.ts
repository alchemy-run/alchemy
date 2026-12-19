import * as AWS from "@alchemy.run/aws";
import { OAuth2CredentialProvider } from "@alchemy.run/aws/BedrockAgentCore";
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
  "getOauth2CredentialProvider on a nonexistent name fails with ResourceNotFoundException",
  () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        control.getOauth2CredentialProvider({ name: "alchemy_nonexistent_probe_0000" }),
      );
      expect(error._tag).toBe("ResourceNotFoundException");
    }),
  { tags: ["provider:aws", "provider:aws:bedrockagentcore", "live"] },
);

test.provider(
  "an OAuth2 client is kept by AgentCore Identity: stored, changed in place, and deleted",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      // The authorization server is described inline, so nothing is fetched.
      const program = (client: { readonly id: string; readonly secret: string }) =>
        Effect.gen(function* () {
          return yield* OAuth2CredentialProvider("Client", {
            credentialProviderVendor: "CustomOauth2",
            oauth2ProviderConfigInput: {
              customOauth2ProviderConfig: {
                oauthDiscovery: {
                  authorizationServerMetadata: {
                    issuer: "https://auth.example.com",
                    authorizationEndpoint: "https://auth.example.com/authorize",
                    tokenEndpoint: "https://auth.example.com/token",
                    responseTypes: ["code"],
                  },
                },
                clientId: client.id,
                clientSecret: Redacted.make(client.secret),
              },
            },
            tags: { fixture: "oauth2-client" },
          });
        });

      // What the service keeps, read where it keeps it.
      const stored = (secretArn: string) =>
        Effect.map(secrets.getSecretValue({ SecretId: secretArn }), (secret) =>
          text(secret.SecretString),
        );
      const clientId = (name: string) =>
        Effect.map(
          control.getOauth2CredentialProvider({ name }),
          (found) => found.oauth2ProviderConfigOutput.customOauth2ProviderConfig?.clientId,
        );

      const first = yield* stack.deploy(
        program({ id: "client-one", secret: "alchemy-secret-one" }),
      );
      expect(first.credentialProviderArn).toContain("/oauth2credentialprovider/");
      expect(yield* clientId(first.name)).toBe("client-one");
      expect(yield* stored(first.clientSecretArn)).toContain("alchemy-secret-one");

      // The same client again changes nothing.
      const unchanged = yield* stack.plan(
        program({ id: "client-one", secret: "alchemy-secret-one" }),
      );
      expect(unchanged.resources.Client?.action).toBe("noop");

      // Another client and secret are stored on the same provider.
      const second = yield* stack.deploy(
        program({ id: "client-two", secret: "alchemy-secret-two" }),
      );
      expect(second.credentialProviderArn).toBe(first.credentialProviderArn);
      expect(yield* clientId(second.name)).toBe("client-two");
      expect(yield* stored(second.clientSecretArn)).toContain("alchemy-secret-two");

      yield* stack.destroy();
      const gone = yield* Effect.flip(control.getOauth2CredentialProvider({ name: first.name }));
      expect(gone._tag).toBe("ResourceNotFoundException");
    }),
  { timeout: 180_000, tags: ["provider:aws", "provider:aws:bedrockagentcore", "live"] },
);
