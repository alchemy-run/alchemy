import * as Braintrust from "@alchemy.run/braintrust";
import { expect } from "@alchemy.run/test";
import * as ProjectTags from "@distilled.cloud/braintrust/project_tags";
import * as Effect from "effect/Effect";
import { logLevel, makeTest, testName } from "./helpers.ts";

const test = makeTest();

test.provider(
  "create, update, and delete a Braintrust ProjectTag",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const projectName = testName("tag-proj", stack.stage);

      const created = yield* stack.deploy(
        Effect.gen(function* () {
          const project = yield* Braintrust.Project("Proj", { name: projectName });
          return yield* Braintrust.ProjectTag("Tag", {
            project_id: project.id,
            name: "hallucination",
            description: "Initial tag",
            color: "#ef4444",
          });
        }),
      );
      expect(created.id).toBeTruthy();

      const fetched = yield* ProjectTags.getProjectTagByProjectTagId({
        project_tag_id: created.id,
      });
      expect(fetched.id).toBe(created.id);

      const updated = yield* stack.deploy(
        Effect.gen(function* () {
          const project = yield* Braintrust.Project("Proj", { name: projectName });
          return yield* Braintrust.ProjectTag("Tag", {
            project_id: project.id,
            name: "hallucination",
            description: "Updated tag",
            color: "#f97316",
          });
        }),
      );
      expect(updated.id).toBe(created.id);
      expect(updated.description).toBe("Updated tag");

      yield* stack.destroy();
    }).pipe(logLevel),
  {
    tags: ["provider:braintrust", "provider:braintrust:project-tag", "live"],
    timeout: 90_000,
  },
);
