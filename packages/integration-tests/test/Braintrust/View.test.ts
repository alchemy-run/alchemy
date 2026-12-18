import * as Braintrust from "@alchemy.run/braintrust";
import { expect } from "@alchemy.run/test";
import * as Views from "@distilled.cloud/braintrust/views";
import * as Effect from "effect/Effect";
import { logLevel, makeTest, testName } from "./helpers.ts";

const test = makeTest();

test.provider(
  "create, update, and delete a Braintrust View",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const projectName = testName("view-proj", stack.stage);

      const created = yield* stack.deploy(
        Effect.gen(function* () {
          const project = yield* Braintrust.Project("Proj", { name: projectName });
          return yield* Braintrust.View("LogsView", {
            object_type: "project",
            object_id: project.id,
            view_type: "logs",
            name: "All Logs",
            description: "Initial view",
          });
        }),
      );
      expect(created.id).toBeTruthy();

      const fetched = yield* Views.getViewByViewId({
        view_id: created.id,
        object_type: created.object_type,
        object_id: created.object_id,
      });
      expect(fetched.id).toBe(created.id);

      const updated = yield* stack.deploy(
        Effect.gen(function* () {
          const project = yield* Braintrust.Project("Proj", { name: projectName });
          return yield* Braintrust.View("LogsView", {
            object_type: "project",
            object_id: project.id,
            view_type: "logs",
            name: "All Logs",
            description: "Updated view",
          });
        }),
      );
      expect(updated.id).toBe(created.id);
      expect(updated.description).toBe("Updated view");

      yield* stack.destroy();
    }).pipe(logLevel),
  {
    tags: ["provider:braintrust", "provider:braintrust:view", "live"],
    timeout: 90_000,
  },
);
