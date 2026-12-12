import * as agentcore from "@distilled.cloud/aws/bedrock-agentcore";
import * as Output from "alchemy/Output";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as AWSBindings from "../AWSBindings.ts";
import type { ApiKeyCredentialProvider } from "./ApiKeyCredentialProvider.ts";
import { GetResourceApiKey } from "./GetResourceApiKey.ts";
import type { WorkloadIdentity } from "./WorkloadIdentity.ts";

/** `arn` without its last `/<kind>/<name>`: the vault or directory it is in. */
const parentOf = (arn: Output.Output<string>, kind: string) =>
  Output.map(arn, (value) => value.slice(0, value.lastIndexOf(`/${kind}/`)));

// Bespoke (not the shared scaffold): two operations and two resources. A
// workload token is asked for first, then exchanged for the key.
export const GetResourceApiKeyHttp = Layer.effect(
  GetResourceApiKey,
  Effect.gen(function* () {
    const bind = yield* AWSBindings.Bind;
    const getWorkloadAccessToken = yield* AWSBindings.withCredentials(
      agentcore.getWorkloadAccessToken,
    );
    const getResourceApiKey = yield* AWSBindings.withCredentials(agentcore.getResourceApiKey);

    return Effect.fn(function* <P extends ApiKeyCredentialProvider>(
      provider: P,
      options: { readonly as: WorkloadIdentity },
    ) {
      const identity = options.as;
      const Provider = yield* provider.name;
      const Workload = yield* identity.name;
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        const identities = [
          identity.workloadIdentityArn,
          parentOf(identity.workloadIdentityArn, "workload-identity"),
        ];
        yield* bind`AWS.BedrockAgentCore.GetResourceApiKey(${provider}, ${identity})`({
          policyStatements: [
            {
              Effect: "Allow",
              Action: ["bedrock-agentcore:GetWorkloadAccessToken"],
              Resource: identities,
            },
            {
              Effect: "Allow",
              Action: ["bedrock-agentcore:GetResourceApiKey"],
              Resource: [
                provider.credentialProviderArn,
                parentOf(provider.credentialProviderArn, "apikeycredentialprovider"),
                ...identities,
              ],
            },
            {
              // The service reads the secret it keeps the key in as the caller.
              Effect: "Allow",
              Action: ["secretsmanager:GetSecretValue"],
              Resource: [provider.apiKeySecretArn],
            },
          ],
        });
      }
      return Effect.fn(`AWS.BedrockAgentCore.GetResourceApiKey(${provider.LogicalId})`)(
        function* () {
          const { workloadAccessToken } = yield* getWorkloadAccessToken({
            workloadName: yield* Workload,
          });
          const { apiKey } = yield* getResourceApiKey({
            workloadIdentityToken: workloadAccessToken,
            resourceCredentialProviderName: yield* Provider,
          });
          return Redacted.isRedacted(apiKey) ? apiKey : Redacted.make(apiKey);
        },
      );
    });
  }),
);
