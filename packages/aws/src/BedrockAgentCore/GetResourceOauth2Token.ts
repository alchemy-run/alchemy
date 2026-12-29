import type * as agentcore from "@distilled.cloud/aws/bedrock-agentcore";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Data from "effect/Data";
import type * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";
import type { OAuth2CredentialProvider } from "./OAuth2CredentialProvider.ts";
import type { WorkloadIdentity } from "./WorkloadIdentity.ts";

/**
 * AgentCore Identity answered without a token: the flow needs a person to
 * sign in first, which a machine-to-machine read cannot do.
 */
export class Oauth2TokenUnavailable extends Data.TaggedError("Oauth2TokenUnavailable")<{
  readonly message: string;
}> {}

/**
 * Gets an OAuth2 access token for a client AgentCore Identity keeps, as a
 * workload identity.
 *
 * The service does the client-credentials exchange itself, so the host
 * never holds the client secret: it asks with its own IAM role and gets a
 * short-lived token for the scopes it named, `Redacted`. The host is
 * granted the workload identity's token and that one credential provider,
 * and nothing else. Provide
 * `AWS.BedrockAgentCore.GetResourceOauth2TokenHttp` on the Function effect
 * to implement the binding.
 *
 * ### Getting a token
 * **Example:** A token for one scope, asked for when a request needs it
 * ```typescript
 * // init
 * const tickets = yield* AWS.BedrockAgentCore.OAuth2CredentialProvider("Tickets", {
 *   credentialProviderVendor: "CustomOauth2",
 *   oauth2ProviderConfigInput: {
 *     customOauth2ProviderConfig: {
 *       oauthDiscovery: { discoveryUrl: "https://auth.example.com/.well-known/openid-configuration" },
 *       clientId: Config.String("TICKETS_CLIENT_ID"),
 *       clientSecret: Config.Redacted("TICKETS_CLIENT_SECRET"),
 *     },
 *   },
 * });
 * const identity = yield* AWS.BedrockAgentCore.WorkloadIdentity("Support");
 * const getToken = yield* AWS.BedrockAgentCore.GetResourceOauth2Token(tickets, {
 *   as: identity,
 *   scopes: ["tickets/read"],
 * });
 *
 * // runtime
 * const token = yield* getToken();
 * ```
 *
 * @binding
 */
export interface GetResourceOauth2Token extends Binding.Service<
  GetResourceOauth2Token,
  "AWS.BedrockAgentCore.GetResourceOauth2Token",
  <P extends OAuth2CredentialProvider>(
    provider: P,
    options: {
      /** The workload identity the host asks as. */
      readonly as: WorkloadIdentity;
      /** The scopes the token is for. */
      readonly scopes: ReadonlyArray<string>;
    },
  ) => Effect.Effect<
    () => Effect.Effect<
      Redacted.Redacted<string>,
      | agentcore.GetResourceOauth2TokenError
      | agentcore.GetWorkloadAccessTokenError
      | Oauth2TokenUnavailable,
      RuntimeContext
    >
  >
> {}
export const GetResourceOauth2Token = Binding.Service<GetResourceOauth2Token>(
  "AWS.BedrockAgentCore.GetResourceOauth2Token",
);
