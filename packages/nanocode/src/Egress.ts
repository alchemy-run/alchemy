import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { HttpClientResponse } from "effect/http/HttpClientResponse";
import type * as Redacted from "effect/Redacted";
import { azureHost, type Backend, type Operations } from "./internal/endpoints.ts";

/**
 * Where a model's requests go, with an API key. The key of a route is read
 * from the environment when it is left out: `ANTHROPIC_API_KEY`,
 * `OPENAI_API_KEY` or `GEMINI_API_KEY` for `direct`, `AWS_BEARER_TOKEN_BEDROCK`
 * for `bedrock`, and `AZURE_OPENAI_API_KEY` for `azure`.
 *
 * Bedrock and Azure OpenAI need no key: see {@link IdentityEgress}.
 *
 * `Text` is a name as the caller holds it: a string in a running host, or a
 * resource attribute where the route is declared at deploy.
 */
export type Egress<Text = string> =
  /** The provider's own API. */
  | { readonly type: "direct"; readonly apiKey?: Redacted.Redacted<string> }
  /** Claude Messages on Amazon Bedrock in `region`, with a Bedrock API key. */
  | {
      readonly type: "bedrock";
      readonly region: string;
      readonly apiKey?: Redacted.Redacted<string>;
    }
  /**
   * The Responses API of an Azure OpenAI deployment. `account` and
   * `deployment` are an `Azure.CognitiveServices.Account` and `Deployment`,
   * or their names.
   */
  | {
      readonly type: "azure";
      readonly account: { readonly customSubDomainName: Text | undefined };
      readonly deployment: { readonly deploymentName: Text };
      readonly apiKey?: Redacted.Redacted<string>;
    };

/** One model request as a provider binding's client takes it. */
interface RoutedRequest<Path extends string> {
  readonly body: Uint8Array;
  readonly headers: Readonly<Record<string, string>>;
  readonly path: Path;
}

/** How a provider binding's client fails: its own tagged error, by its shape. */
export interface BindingFailure {
  readonly _tag: string;
  /** `configuration` and `request` are the caller's to fix: sending again cannot help. */
  readonly reason: string;
  readonly message: string;
}

/**
 * The client of `AWS.Bedrock.AnthropicMessages`, by its shape:
 * `@alchemy.run/aws` is an optional peer, so it is not imported here.
 */
export type BedrockMessages = (
  request: RoutedRequest<Operations["bedrock"]>,
) => Effect.Effect<HttpClientResponse, BindingFailure, RuntimeContext>;

/**
 * The client of `Azure.CognitiveServices.OpenAICreateResponse`, by its shape:
 * `@alchemy.run/azure` is an optional peer, so it is not imported here.
 */
export type AzureResponses = (
  request: RoutedRequest<Operations["azure"]>,
) => Effect.Effect<HttpClientResponse, BindingFailure, RuntimeContext>;

/**
 * Where a model's requests go, authorized by the identity of the host that
 * sends them: its AWS role or Entra ID identity, or the one its platform's
 * signed token federates to. No key is created or stored. Build one with
 * `bedrock` from `@alchemy.run/nanocode/AWS` or `azure` from
 * `@alchemy.run/nanocode/Azure`.
 */
export type IdentityEgress =
  /** Claude Messages on Amazon Bedrock, signed with the host's AWS credentials. */
  | { readonly type: "bedrock"; readonly messages: BedrockMessages }
  /** The Responses API of an Azure OpenAI deployment, with the host's Entra ID token. */
  | { readonly type: "azure"; readonly responses: AzureResponses };

/** Whether an egress is authorized by identity. */
export const byIdentity = (egress: Egress | IdentityEgress): egress is IdentityEgress =>
  "messages" in egress || "responses" in egress;

/** An egress whose key is given, for a model built without reading the environment. */
export type KeyedEgress = Egress extends infer Route
  ? Route extends unknown
    ? Route & { readonly apiKey: Redacted.Redacted<string> }
    : never
  : never;

/** The backend an egress names. */
export const backendOf = (egress: Egress): Backend =>
  egress.type === "azure"
    ? {
        type: "azure",
        host: azureHost(egress.account.customSubDomainName),
        deployment: egress.deployment.deploymentName,
      }
    : egress.type === "bedrock"
      ? { type: "bedrock", region: egress.region }
      : { type: "direct" };
