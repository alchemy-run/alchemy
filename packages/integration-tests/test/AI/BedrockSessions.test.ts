import * as AWS from "@alchemy.run/aws";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { describe } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { converses } from "./converses.ts";
import BedrockSessions from "./fixtures/model-sessions/Bedrock.ts";

const providers = Layer.mergeAll(AWS.providers(), Cloudflare.providers());

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers,
  state: Alchemy.localState(),
});

const Stack = Alchemy.Stack(
  "BedrockSessionsStack",
  { providers, state: Alchemy.localState() },
  Effect.gen(function* () {
    const worker = yield* BedrockSessions;
    return { url: worker.url.as<string>() };
  }),
);

const stack = beforeAll(deploy(Stack), { timeout: 600_000 });
afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack), { timeout: 300_000 });

for (const harness of ["pi", "opencode"] as const) {
  describe(
    `A model on Bedrock in a session on ${harness}`,
    { tags: ["provider:aws", "provider:cloudflare", `provider:${harness}`, "live"] },
    () => {
      for (const [api, layer] of [
        ["anthropic", "AIAWS.AnthropicModel"],
        ["converse", "AIAWS.Model"],
        ["openai", "AIAWS.OpenAIModel"],
      ] as const) {
        test(
          `on ${layer} it calls its tools over several turns, and reads what it sent before from the cache`,
          Effect.gen(function* () {
            const { url } = yield* stack;
            yield* converses(`${url}/${harness}/${api}`);
          }),
          { timeout: 240_000 },
        );
      }
    },
  );
}
