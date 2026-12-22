import type { KeyedEgress } from "@alchemy.run/nanocode";
import * as Config from "effect/Config";

// The provider models and routes the live suites use, read through Config so
// one selection serves both the deployed Agent and the turns sent to it.
const text = (name: string, fallback: string) =>
  Config.String(name).pipe(Config.withDefault(fallback));

export const anthropicModel = text("ANTHROPIC_MODEL", "claude-sonnet-5-5");
export const openaiModel = text("OPENAI_MODEL", "gpt-5.4-mini");
export const geminiModel = text("GEMINI_MODEL", "gemini-3.1-flash-lite");
export const bedrockModel = text("BEDROCK_MODEL", "us.anthropic.claude-sonnet-5-5");
export const azureModel = text("AZURE_OPENAI_MODEL", "gpt-5.4-mini");

type Route = Config.Config<KeyedEgress>;

export const direct = (name: string): Route =>
  Config.map(Config.Redacted(name), (apiKey) => ({ type: "direct", apiKey }));

export const bedrockRoute: Route = Config.map(
  Config.all({
    region: text("BEDROCK_REGION", "us-east-1"),
    apiKey: Config.Redacted("AWS_BEARER_TOKEN_BEDROCK"),
  }),
  (route) => ({ type: "bedrock", ...route }),
);

export const azureRoute: Route = Config.map(
  Config.all({
    account: Config.String("AZURE_OPENAI_ACCOUNT"),
    deployment: Config.String("AZURE_OPENAI_DEPLOYMENT"),
    apiKey: Config.Redacted("AZURE_OPENAI_API_KEY"),
  }),
  ({ account, deployment, apiKey }) => ({
    type: "azure",
    account: { customSubDomainName: account },
    deployment: { deploymentName: deployment },
    apiKey,
  }),
);
