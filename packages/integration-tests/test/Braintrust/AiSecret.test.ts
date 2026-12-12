import * as Braintrust from "@alchemy.run/braintrust";
import { expect } from "@alchemy.run/test";
import * as AiSecrets from "@distilled.cloud/braintrust/ai_secrets";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { logLevel, makeTest, testName } from "./helpers.ts";

const test = makeTest();

test.provider(
  "create, update, and delete a Braintrust AiSecret",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const name = testName("ai-secret", stack.stage);

      const created = yield* stack.deploy(
        Braintrust.AiSecret("Secret", {
          name,
          type: "openai",
          secret: Redacted.make("sk-test-initial"),
          // Placeholder credentials must never be candidates for concurrent model calls.
          metadata: { models: [], excludeDefaultModels: true },
        }),
      );
      expect(created.id).toBeTruthy();

      const fetched = yield* AiSecrets.getAiSecretByAiSecretId({ ai_secret_id: created.id });
      expect(fetched.id).toBe(created.id);

      const updated = yield* stack.deploy(
        Braintrust.AiSecret("Secret", {
          name,
          type: "openai",
          secret: Redacted.make("sk-test-updated"),
          metadata: { models: [], excludeDefaultModels: true },
        }),
      );
      expect(updated.id).toBe(created.id);

      yield* stack.destroy();
    }).pipe(logLevel),
  {
    tags: ["provider:braintrust", "provider:braintrust:ai-secret", "live"],
    timeout: 90_000,
  },
);
