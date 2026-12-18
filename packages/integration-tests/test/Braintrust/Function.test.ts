import * as Braintrust from "@alchemy.run/braintrust";
import { expect } from "@alchemy.run/test";
import * as Functions from "@distilled.cloud/braintrust/functions";
import * as Effect from "effect/Effect";
import { logLevel, makeTest, testName } from "./helpers.ts";

const test = makeTest();

test.provider(
  "create, update, and delete a Braintrust Function",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const projectName = testName("fn-proj", stack.stage);
      const slug = testName("fn", stack.stage);

      const created = yield* stack.deploy(
        Effect.gen(function* () {
          const project = yield* Braintrust.Project("Proj", { name: projectName });
          return yield* Braintrust.Function("Fn", {
            project_id: project.id,
            name: "Summarizer",
            slug,
            description: "Initial function",
            function_data: { type: "prompt" },
            prompt_data: {
              prompt: {
                type: "chat",
                messages: [{ role: "user", content: "Summarize: {{input}}" }],
              },
              options: { model: "gpt-4o-mini" },
            },
          });
        }),
      );
      expect(created.id).toBeTruthy();

      const fetched = yield* Functions.getFunctionByFunctionId({ function_id: created.id });
      expect(fetched.id).toBe(created.id);

      const updated = yield* stack.deploy(
        Effect.gen(function* () {
          const project = yield* Braintrust.Project("Proj", { name: projectName });
          return yield* Braintrust.Function("Fn", {
            project_id: project.id,
            name: "Summarizer",
            slug,
            description: "Updated function",
            function_data: { type: "prompt" },
            prompt_data: {
              prompt: {
                type: "chat",
                messages: [{ role: "user", content: "Concisely summarize: {{input}}" }],
              },
              options: { model: "gpt-4o-mini" },
            },
          });
        }),
      );
      expect(updated.id).toBe(created.id);
      expect(updated.description).toBe("Updated function");

      yield* stack.destroy();
    }).pipe(logLevel),
  {
    tags: ["provider:braintrust", "provider:braintrust:function", "live"],
    timeout: 90_000,
  },
);
