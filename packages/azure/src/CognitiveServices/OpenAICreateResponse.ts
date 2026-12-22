import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type { ConfigError } from "effect/Config";
import * as Data from "effect/Data";
import type * as Effect from "effect/Effect";
import type { HttpClientResponse } from "effect/http/HttpClientResponse";

/**
 * The account a Responses binding calls: an `Azure.CognitiveServices.Account`,
 * or the ARM ID and custom subdomain of one this stack does not manage.
 */
export interface OpenAIResponseAccount {
  /** ARM ID of the account. The binding's role is assigned on it. */
  readonly accountId: string;
  /** The account's custom subdomain: Entra ID tokens only work on `{subdomain}.openai.azure.com`. */
  readonly customSubDomainName: string | undefined;
}

/** The deployment a Responses binding runs: an `Azure.CognitiveServices.Deployment`, or its name. */
export interface OpenAIResponseDeployment {
  readonly deploymentName: string;
}

/** One request to the OpenAI Responses API, as the caller's OpenAI client built it. */
export interface OpenAICreateResponseRequest {
  /**
   * The request body, a JSON object. Azure names a deployment where OpenAI
   * names a model, so the binding replaces `model` with the bound deployment
   * and sends everything else as it is.
   */
  body: Uint8Array | string;
  /**
   * OpenAI headers to send. Credential and transport headers
   * (`authorization`, `api-key`, `x-api-key`, `host`, `content-length`) are
   * dropped: the binding authorizes the request.
   * @default { "content-type": "application/json" }
   */
  headers?: Readonly<Record<string, string>>;
  /**
   * The operation under `/openai/v1/`.
   * @default "responses"
   */
  path?: "responses" | "responses/compact";
}

/**
 * The request never got an answer from Azure OpenAI: the account has no
 * custom subdomain or the deployment has no name (`configuration`), the body
 * is not a JSON object (`request`), no Entra ID token could be had
 * (`credentials`), or the connection failed (`transport`). An answer with an
 * error status is not a failure: it is returned as is.
 */
export class OpenAICreateResponseError extends Data.TaggedError("AzureOpenAICreateResponseError")<{
  readonly reason: "configuration" | "request" | "credentials" | "transport";
  readonly message: string;
  readonly cause?: unknown;
}> {}

/**
 * Call the OpenAI Responses API on a model deployment of an Azure OpenAI
 * account, at `https://{subdomain}.openai.azure.com/openai/v1/responses`:
 * the protocol of OpenAI's own API, so an OpenAI client or agent runtime
 * works unchanged. The response (status, headers, and a JSON or
 * server-sent-event body) passes through untouched, and so does the request
 * body apart from `model`, which becomes the deployment's name. Each request
 * carries an Entra ID token of the host's identity, so no account key is
 * read or stored.
 *
 * Binding assigns a custom role (`AzureOpenAIResponseRole`, one per stack)
 * with exactly the data action `OpenAI/responses/write`, on the account only.
 * The built-in **Cognitive Services OpenAI User** role also reads every
 * Azure OpenAI object and runs every deployment kind. The account needs a
 * custom subdomain (`Azure.CognitiveServices.Account` sets one by default).
 * A call on an account without one, or with an empty deployment name, fails:
 * it is never sent anywhere else.
 * On a host with a managed identity the role goes to that identity; a host
 * whose platform signs identity tokens (a Cloudflare Worker, an AWS Lambda,
 * Cloud Run) federates to an Entra application without a secret (see
 * `AzureBindings`).
 * Provide {@link OpenAICreateResponseHttp}.
 *
 * ### Calling OpenAICreateResponse
 * **Example:** Stream a response from a Function
 * ```typescript
 * // init
 * const respond = yield* Azure.CognitiveServices.OpenAICreateResponse(account, deployment);
 *
 * // runtime: `model` is replaced by the deployment's name
 * const response = yield* respond({
 *   body: JSON.stringify({ model: "gpt-5.4-mini", input: "Say hello", stream: true }),
 * });
 * // response.status, response.headers, and response.stream (server-sent events)
 * ```
 *
 * **Example:** An account this stack does not manage
 * ```typescript
 * const respond = yield* Azure.CognitiveServices.OpenAICreateResponse(
 *   { accountId: "/subscriptions/…/accounts/shared-openai", customSubDomainName: "shared-openai" },
 *   { deploymentName: "chat" },
 * );
 * ```
 *
 * @binding
 * @category CognitiveServices
 */
export interface OpenAICreateResponse extends Binding.Service<
  OpenAICreateResponse,
  "Azure.CognitiveServices.OpenAICreateResponse",
  (
    account: OpenAIResponseAccount,
    deployment: OpenAIResponseDeployment,
  ) => Effect.Effect<
    (
      request: OpenAICreateResponseRequest,
    ) => Effect.Effect<HttpClientResponse, OpenAICreateResponseError, RuntimeContext>,
    ConfigError
  >
> {}

export const OpenAICreateResponse = Binding.Service<OpenAICreateResponse>(
  "Azure.CognitiveServices.OpenAICreateResponse",
);
