import * as CognitiveServices from "@alchemy.run/azure/CognitiveServices";
import { describe, expect, test } from "@alchemy.run/test";
import { fromStaticToken } from "@distilled.cloud/azure";
import { RuntimeContext } from "alchemy/RuntimeContext";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";

// An Entra ID token of the signed-in identity, never the account's key:
// AZURE_OPENAI_ENTRA_TOKEN="$(az account get-access-token \
//   --resource https://cognitiveservices.azure.com --query accessToken -o tsv)"
const gated =
  !process.env.AZURE_OPENAI_ENTRA_TOKEN ||
  !process.env.AZURE_OPENAI_ACCOUNT ||
  !process.env.AZURE_OPENAI_DEPLOYMENT;
const credentials = Layer.unwrap(
  Effect.map(Config.Redacted("AZURE_OPENAI_ENTRA_TOKEN"), (bearerToken) =>
    fromStaticToken({ bearerToken, subscriptionId: "" }),
  ),
);

describe(
  "CognitiveServices.OpenAICreateResponse",
  { tags: ["live", "provider:azure:cognitiveservices"] },
  () => {
    test.effect.skipIf(gated)(
      "an Entra-authorized Responses request streams OpenAI events back from the deployment",
      () =>
        Effect.gen(function* () {
          const respond = yield* CognitiveServices.OpenAICreateResponse(
            {
              accountId: "",
              customSubDomainName: yield* Config.NonEmptyString("AZURE_OPENAI_ACCOUNT"),
            },
            { deploymentName: yield* Config.NonEmptyString("AZURE_OPENAI_DEPLOYMENT") },
          );
          const response = yield* respond({
            // Not a deployment: the binding names the bound one.
            body: JSON.stringify({ model: "gpt-unbound", input: "Say hello.", stream: true }),
          });
          const text = yield* response.text;
          expect(response.status, text).toBe(200);
          expect(response.headers["content-type"]).toContain("text/event-stream");
          expect(text).toContain("event: response.created");
          expect(text).toContain("event: response.completed");

          // An error keeps OpenAI's shape and status: the caller's client reads it.
          const refused = yield* respond({ body: JSON.stringify({ input: 1 }) });
          expect(refused.status).toBe(400);
          expect(yield* refused.json).toMatchObject({ error: {} });
        }).pipe(
          Effect.provide(
            Layer.merge(
              RuntimeContext.phantom,
              CognitiveServices.OpenAICreateResponseHttp.pipe(
                Layer.provide(Layer.mergeAll(credentials, FetchHttpClient.layer)),
              ),
            ),
          ),
        ),
      { timeout: 60000 },
    );
  },
);
