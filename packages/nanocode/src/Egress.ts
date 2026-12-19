import type * as Redacted from "effect/Redacted";
import { azureHost, type Backend } from "./internal/endpoints.ts";

/**
 * Where a model's requests go and the credential they carry. The key of a
 * route is read from the environment when it is left out: `ANTHROPIC_API_KEY`,
 * `OPENAI_API_KEY` or `GEMINI_API_KEY` for `direct`, `AWS_BEARER_TOKEN_BEDROCK`
 * for `bedrock`, and `AZURE_OPENAI_API_KEY` for `azure`.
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
