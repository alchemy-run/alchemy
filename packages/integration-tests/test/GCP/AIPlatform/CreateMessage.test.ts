import * as GCP from "@alchemy.run/gcp";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import { Action } from "alchemy/Action";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

const { test } = Test.make({ providers: GCP.providers() });

const tags = ["provider:gcp", "provider:gcp:aiplatform", "live"];

/** Ask `model` for a word, and read the whole answer. */
const asked = (id: string, model: string | GCP.AIPlatform.AnthropicPublisherModel) =>
  Action(
    id,
    Effect.gen(function* () {
      const createMessage = yield* GCP.AIPlatform.CreateMessage(model);
      return Effect.fn(function* () {
        const response = yield* createMessage({
          body: JSON.stringify({
            max_tokens: 64,
            messages: [{ role: "user", content: "Reply with exactly: pong" }],
          }),
        });
        const body = yield* response.body.pipe(Stream.decodeText(), Stream.mkString);
        return { status: response.status, body };
      });
    }),
  );

// Vertex AI answers for a model that is not there whether or not the project
// may use Claude: the request was signed in, and went where it should.
test.provider(
  "CreateMessage answers with Google's own error for a model that is not there",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const out = yield* stack.deploy(asked("Global", "claude-not-a-model")({}));
      expect(out.status).toBe(404);
      expect(out.body).toContain("locations/global/publishers/anthropic/models/claude-not-a-model");

      const eu = yield* stack.deploy(
        asked("Eu", { model: "claude-not-a-model", location: "eu" })({}),
      );
      expect(eu.status).toBe(404);
      expect(eu.body).toContain("locations/eu/publishers/anthropic");
      yield* stack.destroy();
    }),
  { tags, timeout: 120_000 },
);

// Claude has to be enabled for the project in Model Garden, under Anthropic's
// terms: https://console.cloud.google.com/vertex-ai/model-garden
test.provider.skipIf(!process.env.GCP_TEST_CLAUDE)(
  "CreateMessage has Claude answer",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const out = yield* stack.deploy(asked("Claude", "claude-haiku-5-5")({}));
      expect(out.status).toBe(200);
      expect(out.body.toLowerCase()).toContain("pong");
      yield* stack.destroy();
    }),
  { tags, timeout: 120_000 },
);
