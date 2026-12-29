import * as agentcore from "@distilled.cloud/aws/bedrock-agentcore";
import * as Output from "alchemy/Output";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as AWSBindings from "../AWSBindings.ts";
import { GetResourceOauth2Token, Oauth2TokenUnavailable } from "./GetResourceOauth2Token.ts";
import type { OAuth2CredentialProvider } from "./OAuth2CredentialProvider.ts";
import type { WorkloadIdentity } from "./WorkloadIdentity.ts";

/** `arn` without its last `/<kind>/<name>`: the vault or directory it is in. */
const parentOf = (arn: Output.Output<string>, kind: string) =>
  Output.map(arn, (value) => value.slice(0, value.lastIndexOf(`/${kind}/`)));

// Bespoke (not the shared scaffold): two operations and two resources. A
// workload token is asked for first, then exchanged for the access token.
export const GetResourceOauth2TokenHttp = Layer.effect(
  GetResourceOauth2Token,
  Effect.gen(function* () {
    const bind = yield* AWSBindings.Bind;
    const getWorkloadAccessToken = yield* AWSBindings.withCredentials(
      agentcore.getWorkloadAccessToken,
    );
    const getResourceOauth2Token = yield* AWSBindings.withCredentials(
      agentcore.getResourceOauth2Token,
    );

    return Effect.fn(function* <P extends OAuth2CredentialProvider>(
      provider: P,
      options: { readonly as: WorkloadIdentity; readonly scopes: ReadonlyArray<string> },
    ) {
      const identity = options.as;
      const Provider = yield* provider.name;
      const Workload = yield* identity.name;
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        const identities = [
          identity.workloadIdentityArn,
          parentOf(identity.workloadIdentityArn, "workload-identity"),
        ];
        yield* bind`AWS.BedrockAgentCore.GetResourceOauth2Token(${provider}, ${identity})`({
          policyStatements: [
            {
              Effect: "Allow",
              Action: ["bedrock-agentcore:GetWorkloadAccessToken"],
              Resource: identities,
            },
            {
              Effect: "Allow",
              Action: ["bedrock-agentcore:GetResourceOauth2Token"],
              Resource: [
                provider.credentialProviderArn,
                parentOf(provider.credentialProviderArn, "oauth2credentialprovider"),
                ...identities,
              ],
            },
            {
              // The service reads the secret it keeps the client secret in as the caller.
              Effect: "Allow",
              Action: ["secretsmanager:GetSecretValue"],
              Resource: [provider.clientSecretArn],
            },
          ],
        });
      }
      return Effect.fn(`AWS.BedrockAgentCore.GetResourceOauth2Token(${provider.LogicalId})`)(
        function* () {
          const { workloadAccessToken } = yield* getWorkloadAccessToken({
            workloadName: yield* Workload,
          });
          const { accessToken } = yield* getResourceOauth2Token({
            workloadIdentityToken: workloadAccessToken,
            resourceCredentialProviderName: yield* Provider,
            scopes: [...options.scopes],
            // The client's own credentials: no person signs in.
            oauth2Flow: "M2M",
          });
          if (accessToken === undefined) {
            return yield* new Oauth2TokenUnavailable({
              message:
                "AgentCore Identity gave no token: the provider's flow needs a person to sign in.",
            });
          }
          return Redacted.isRedacted(accessToken) ? accessToken : Redacted.make(accessToken);
        },
      );
    });
  }),
);
