import * as Braintrust from "@alchemy.run/braintrust";
import { expect } from "@alchemy.run/test";
import * as Effect from "effect/Effect";
import { logLevel, makeTest, testName } from "./helpers.ts";

const test = makeTest();

test.provider(
  "create, update, and delete a Braintrust CustomColumn",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const projectName = testName("col-proj", stack.stage);

      const created = yield* stack.deploy(
        Effect.gen(function* () {
          const project = yield* Braintrust.Project("Proj", { name: projectName });
          return yield* Braintrust.CustomColumn("Col", {
            object_type: "project",
            object_id: project.id,
            subtype: "project_log",
            name: "Total Tokens",
            expr: "metrics.prompt_tokens + metrics.completion_tokens",
          });
        }),
      );
      expect(created.id).toBeTruthy();

      const updated = yield* stack.deploy(
        Effect.gen(function* () {
          const project = yield* Braintrust.Project("Proj", { name: projectName });
          return yield* Braintrust.CustomColumn("Col", {
            object_type: "project",
            object_id: project.id,
            subtype: "project_log",
            name: "All Tokens",
            expr: "metrics.tokens",
          });
        }),
      );
      expect(updated.id).toBe(created.id);
      expect(updated.name).toBe("All Tokens");

      yield* stack.destroy();
    }).pipe(logLevel),
  {
    tags: ["provider:braintrust", "provider:braintrust:custom-column", "live"],
    timeout: 90_000,
  },
);
