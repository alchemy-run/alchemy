import * as Braintrust from "@alchemy.run/braintrust";
import { expect } from "@alchemy.run/test";
import * as Prompts from "@distilled.cloud/braintrust/prompts";
import * as Effect from "effect/Effect";
import { logLevel, makeTest, testName } from "./helpers.ts";

const test = makeTest();

test.provider(
  "create, update, and delete a Braintrust Prompt",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const projectName = testName("prompt-proj", stack.stage);
      const slug = testName("prompt", stack.stage);

      const created = yield* stack.deploy(
        Effect.gen(function* () {
          const project = yield* Braintrust.Project("Proj", { name: projectName });
          return yield* Braintrust.Prompt("Prompt", {
            project_id: project.id,
            name: "Greeting Prompt",
            slug,
            description: "Initial prompt",
            prompt_data: {
              prompt: {
                type: "chat",
                messages: [{ role: "user", content: "Say hello to {{name}}" }],
              },
              options: { model: "gpt-4o-mini" },
            },
          });
        }),
      );
      expect(created.id).toBeTruthy();

      const fetched = yield* Prompts.getPromptByPromptId({ prompt_id: created.id });
      expect(fetched.id).toBe(created.id);

      const updated = yield* stack.deploy(
        Effect.gen(function* () {
          const project = yield* Braintrust.Project("Proj", { name: projectName });
          return yield* Braintrust.Prompt("Prompt", {
            project_id: project.id,
            name: "Greeting Prompt",
            slug,
            description: "Updated prompt",
            prompt_data: {
              prompt: {
                type: "chat",
                messages: [{ role: "user", content: "Warmly greet {{name}}" }],
              },
              options: { model: "gpt-4o-mini" },
            },
          });
        }),
      );
      expect(updated.id).toBe(created.id);
      expect(updated.description).toBe("Updated prompt");

      yield* stack.destroy();
    }).pipe(logLevel),
  {
    tags: ["provider:braintrust", "provider:braintrust:prompt", "live"],
    timeout: 90_000,
  },
);
