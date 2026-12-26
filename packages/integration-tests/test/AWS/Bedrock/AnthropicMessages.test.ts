import * as Bedrock from "@alchemy.run/aws/Bedrock";
import { describe, expect, test } from "@alchemy.run/test";
import { fromNodeProviderChain } from "@distilled.cloud/aws/Credentials";
import { Region } from "@distilled.cloud/aws/Region";
import { RuntimeContext } from "alchemy/RuntimeContext";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";

// Signs with the caller's own AWS identity (the standard chain: `AWS_PROFILE`
// or `AWS_ACCESS_KEY_ID`, with `AWS_REGION` when the profile names none),
// never a Bedrock API key.
const gated =
  !process.env.BEDROCK_REGION || !(process.env.AWS_PROFILE ?? process.env.AWS_ACCESS_KEY_ID);
const region = Layer.unwrap(
  Effect.map(Config.NonEmptyString("BEDROCK_REGION"), (name) =>
    Layer.succeed(Region, Effect.succeed(name)),
  ),
);

describe("Bedrock.AnthropicMessages", { tags: ["live", "provider:aws:bedrock"] }, () => {
  test.effect.skipIf(gated)(
    "a SigV4-signed Messages request streams Anthropic events back",
    () =>
      Effect.gen(function* () {
        const model = yield* Config.String("BEDROCK_MODEL").pipe(
          Config.withDefault("us.anthropic.claude-sonnet-5-5"),
        );
        const messages = yield* Bedrock.AnthropicMessages(model);
        const response = yield* messages({
          body: JSON.stringify({
            model,
            max_tokens: 32,
            stream: true,
            messages: [{ role: "user", content: "Say hello." }],
          }),
        });
        const text = yield* response.text;
        expect(response.status, text).toBe(200);
        expect(response.headers["content-type"]).toContain("text/event-stream");
        expect(text).toContain("event: message_start");
        expect(text).toContain("event: message_stop");

        // An error keeps Anthropic's shape and status: the caller's client reads it.
        const refused = yield* messages({ body: JSON.stringify({ model, messages: [] }) });
        expect(refused.status).toBe(400);
        expect(yield* refused.json).toMatchObject({ type: "error" });
      }).pipe(
        Effect.provide(
          Bedrock.AnthropicMessagesHttp.pipe(
            Layer.merge(RuntimeContext.phantom),
            Layer.provide(Layer.mergeAll(fromNodeProviderChain(), region, FetchHttpClient.layer)),
          ),
        ),
      ),
    { timeout: 60000 },
  );
});
