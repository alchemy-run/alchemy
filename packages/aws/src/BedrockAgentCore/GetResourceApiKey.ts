import type * as agentcore from "@distilled.cloud/aws/bedrock-agentcore";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";
import type { ApiKeyCredentialProvider } from "./ApiKeyCredentialProvider.ts";
import type { WorkloadIdentity } from "./WorkloadIdentity.ts";

/**
 * Reads an API key AgentCore Identity keeps, as a workload identity.
 *
 * The key is in no environment variable and no deploy artifact: the host
 * asks for it when it needs it, with its own IAM role, and gets it
 * `Redacted`. The host is granted the workload identity's token and that
 * one credential provider's key, and nothing else. Provide
 * `AWS.BedrockAgentCore.GetResourceApiKeyHttp` on the Function effect to
 * implement the binding.
 *
 * Use it in a tool that runs in your program, so a model's sandbox calls
 * the API through the tool and never holds the key.
 *
 * ### Reading a key
 * **Example:** A key read when a request needs it
 * ```typescript
 * // init
 * const key = yield* AWS.BedrockAgentCore.ApiKeyCredentialProvider("LinearKey", {
 *   apiKey: Config.Redacted("LINEAR_API_KEY"),
 * });
 * const identity = yield* AWS.BedrockAgentCore.WorkloadIdentity("Tickets");
 * const readKey = yield* AWS.BedrockAgentCore.GetResourceApiKey(key, { as: identity });
 * const client = yield* HttpClient.HttpClient;
 *
 * // runtime
 * const apiKey = yield* readKey();
 * const response = yield* client.execute(
 *   HttpClientRequest.get("https://api.linear.app/graphql").pipe(
 *     HttpClientRequest.bearerToken(Redacted.value(apiKey)),
 *   ),
 * );
 * ```
 *
 * @binding
 */
export interface GetResourceApiKey extends Binding.Service<
  GetResourceApiKey,
  "AWS.BedrockAgentCore.GetResourceApiKey",
  <P extends ApiKeyCredentialProvider>(
    provider: P,
    options: {
      /** The workload identity the host reads the key as. */
      readonly as: WorkloadIdentity;
    },
  ) => Effect.Effect<
    () => Effect.Effect<
      Redacted.Redacted<string>,
      agentcore.GetResourceApiKeyError | agentcore.GetWorkloadAccessTokenError,
      RuntimeContext
    >
  >
> {}
export const GetResourceApiKey = Binding.Service<GetResourceApiKey>(
  "AWS.BedrockAgentCore.GetResourceApiKey",
);
