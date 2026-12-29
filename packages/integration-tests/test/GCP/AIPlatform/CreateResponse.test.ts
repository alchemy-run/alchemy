import * as GCP from "@alchemy.run/gcp";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import { Action } from "alchemy/Action";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

const { test } = Test.make({ providers: GCP.providers() });

const tags = ["provider:gcp", "provider:gcp:aiplatform", "live"];

/** Ask `model` for a word, and read the whole answer. */
const asked = (id: string, model: string | GCP.AIPlatform.OpenAIPublisherModel) =>
  Action(
    id,
    Effect.gen(function* () {
      const createResponse = yield* GCP.AIPlatform.CreateResponse(model);
      return Effect.fn(function* () {
        const response = yield* createResponse({
          body: JSON.stringify({ input: "Reply with exactly: pong", store: false }),
        });
        const body = yield* response.body.pipe(Stream.decodeText(), Stream.mkString);
        return { status: response.status, body };
      });
    }),
  );

// Vertex AI answers for a model that is not there whether or not the project
// may use OpenAI's: the request was signed in, and went where it should.
test.provider(
  "CreateResponse answers with Google's own error for a model that is not there",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const out = yield* stack.deploy(asked("Global", "gpt-not-a-model")({}));
      expect(out.status).toBe(404);
      expect(out.body).toContain("Publisher model `gpt-not-a-model` was not found");

      const us = yield* stack.deploy(asked("Us", { model: "gpt-not-a-model", location: "us" })({}));
      expect(us.status).toBe(404);
      expect(us.body).toContain("Publisher model `gpt-not-a-model` was not found");
      yield* stack.destroy();
    }),
  { tags, timeout: 120_000 },
);

// Google gives a project access to OpenAI's models on application:
// https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/partner-models/openai
test.provider.skipIf(!process.env.GCP_TEST_OPENAI)(
  "CreateResponse has GPT answer",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const out = yield* stack.deploy(asked("Gpt", "gpt-6-luna")({}));
      expect(out.status).toBe(200);
      expect(out.body.toLowerCase()).toContain("pong");
      yield* stack.destroy();
    }),
  { tags, timeout: 120_000 },
);
