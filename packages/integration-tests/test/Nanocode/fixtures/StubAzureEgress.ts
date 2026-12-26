import { OpenAICreateResponse } from "@alchemy.run/azure/CognitiveServices";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as NanocodeAzure from "@alchemy.run/nanocode/Azure";
import * as Effect from "effect/Effect";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import { codex, sse } from "./ModelStreams.ts";

/** `azureEgress` over a stub binding that answers with the operation it was asked for. */
export default class StubAzureEgress extends Cloudflare.Worker<StubAzureEgress>()(
  "StubAzureEgress",
  { main: import.meta.url, workersDev: false, compatibility: { flags: ["nodejs_compat"] } },
  NanocodeAzure.azureEgress(
    { accountId: "/subscriptions/s/accounts/a", customSubDomainName: "acme" },
    { deploymentName: "chat" },
  ).pipe(
    Effect.provide(
      Layer.succeed(OpenAICreateResponse, () =>
        Effect.succeed(({ path }) =>
          Effect.succeed(
            HttpClientResponse.fromWeb(
              HttpClientRequest.post("https://azure.example"),
              sse(codex("azure " + path)),
            ),
          ),
        ),
      ),
    ),
  ),
) {}
