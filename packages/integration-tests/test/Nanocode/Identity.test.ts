import * as AI from "@alchemy.run/ai";
import * as Bedrock from "@alchemy.run/aws/Bedrock";
import * as CognitiveServices from "@alchemy.run/azure/CognitiveServices";
import { HarnessLive } from "@alchemy.run/nanocode";
import * as NanocodeAWS from "@alchemy.run/nanocode/AWS";
import * as NanocodeAzure from "@alchemy.run/nanocode/Azure";
import { SqliteStorage } from "@alchemy.run/nanocode/Bun";
import { describe, expect, test } from "@alchemy.run/test";
import { fromNodeProviderChain } from "@distilled.cloud/aws/Credentials";
import { Region } from "@distilled.cloud/aws/Region";
import { fromStaticToken } from "@distilled.cloud/azure";
import { RuntimeContext } from "alchemy/RuntimeContext";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import { azureModel, bedrockModel } from "./fixtures/LiveModels.ts";

// A native model that reaches its cloud as whoever runs the test, with no
// model key in the process.
//   AWS: the standard chain (`AWS_PROFILE` or `AWS_ACCESS_KEY_ID`) and `BEDROCK_REGION`.
//   Azure: AZURE_OPENAI_ENTRA_TOKEN="$(az account get-access-token \
//     --resource https://cognitiveservices.azure.com --query accessToken -o tsv)"
const noAws =
  !process.env.BEDROCK_REGION || !(process.env.AWS_PROFILE ?? process.env.AWS_ACCESS_KEY_ID);
const noAzure =
  !process.env.AZURE_OPENAI_ENTRA_TOKEN ||
  !process.env.AZURE_OPENAI_ACCOUNT ||
  !process.env.AZURE_OPENAI_DEPLOYMENT;

const region = Layer.unwrap(
  Effect.map(Config.NonEmptyString("BEDROCK_REGION"), (name) =>
    Layer.succeed(Region, Effect.succeed(name)),
  ),
);
const entra = Layer.unwrap(
  Effect.map(Config.Redacted("AZURE_OPENAI_ENTRA_TOKEN"), (bearerToken) =>
    fromStaticToken({ bearerToken, subscriptionId: "" }),
  ),
);
const azure = Config.all({
  model: azureModel,
  subdomain: Config.NonEmptyString("AZURE_OPENAI_ACCOUNT"),
  deployment: Config.NonEmptyString("AZURE_OPENAI_DEPLOYMENT"),
});

class Direct extends AI.Model<Direct>()("identity-live") {}
class Agent extends (AI.Process<Agent>()("IdentityLive", {
  description: "Exercise native model dispatch by identity.",
})`Answer briefly.`) {}

const greeted = <E>(model: Layer.Layer<Direct, E>) =>
  Effect.gen(function* () {
    const response = yield* (yield* Agent).get("live").prompt("Say hello briefly.");
    expect(response.text.trim().length).toBeGreaterThan(0);
  }).pipe(
    Effect.provide(
      Layer.mergeAll(HarnessLive, AI.DefaultModel(Direct), RuntimeContext.phantom).pipe(
        Layer.provideMerge(Layer.mergeAll(model, SqliteStorage(":memory:"))),
      ),
    ),
  );

describe("Native providers by identity", { tags: ["provider:nanocode", "live"] }, () => {
  test.effect.skipIf(noAws)(
    "claude responds from Bedrock, signed as the caller's AWS identity",
    () =>
      greeted(
        Layer.unwrap(
          Effect.map(bedrockModel, (model) =>
            NanocodeAWS.bedrockModel(Direct, {
              model,
              max_tokens: 256,
            }),
          ),
        ).pipe(
          Layer.provide(
            Bedrock.AnthropicMessagesHttp.pipe(
              Layer.provide(Layer.mergeAll(fromNodeProviderChain(), region, FetchHttpClient.layer)),
            ),
          ),
        ),
      ),
    { timeout: 60000 },
  );

  test.effect.skipIf(noAzure)(
    "codex responds from an Azure OpenAI deployment, with the caller's Entra ID token",
    () =>
      greeted(
        Layer.unwrap(
          Effect.map(azure, ({ model, subdomain, deployment }) =>
            NanocodeAzure.azureModel(Direct, {
              provider: "codex",
              model,
              account: { accountId: "", customSubDomainName: subdomain },
              deployment: { deploymentName: deployment },
            }),
          ),
        ).pipe(
          Layer.provide(
            CognitiveServices.OpenAICreateResponseHttp.pipe(
              Layer.provide(Layer.mergeAll(entra, FetchHttpClient.layer)),
            ),
          ),
        ),
      ),
    { timeout: 60000 },
  );
});
