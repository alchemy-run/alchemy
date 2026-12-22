import { AnthropicMessages } from "@alchemy.run/aws/Bedrock";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as NanocodeAWS from "@alchemy.run/nanocode/AWS";
import * as Effect from "effect/Effect";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import { claude, sse } from "./ModelStreams.ts";

/** `bedrockEgress` over a stub binding that answers with the operation it was asked for. */
export default class StubBedrockEgress extends Cloudflare.Worker<StubBedrockEgress>()(
  "StubBedrockEgress",
  { main: import.meta.url, workersDev: false, compatibility: { flags: ["nodejs_compat"] } },
  NanocodeAWS.bedrockEgress("us.anthropic.claude-sonnet-5-5").pipe(
    Effect.provide(
      Layer.succeed(AnthropicMessages, () =>
        Effect.succeed(({ path }) =>
          Effect.succeed(
            HttpClientResponse.fromWeb(
              HttpClientRequest.post("https://bedrock.example"),
              sse(claude("bedrock " + path)),
            ),
          ),
        ),
      ),
    ),
  ),
) {}
