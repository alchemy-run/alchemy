import * as Braintrust from "@alchemy.run/braintrust";
import { expect } from "@alchemy.run/test";
import * as ProjectScores from "@distilled.cloud/braintrust/project_scores";
import * as Effect from "effect/Effect";
import { logLevel, makeTest, testName } from "./helpers.ts";

const test = makeTest();

test.provider(
  "create, update, and delete a Braintrust ProjectScore",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const projectName = testName("score-proj", stack.stage);

      const created = yield* stack.deploy(
        Effect.gen(function* () {
          const project = yield* Braintrust.Project("Proj", { name: projectName });
          return yield* Braintrust.ProjectScore("Score", {
            project_id: project.id,
            name: "Helpfulness",
            score_type: "slider",
            description: "Initial score",
          });
        }),
      );
      expect(created.id).toBeTruthy();

      const fetched = yield* ProjectScores.getProjectScoreByProjectScoreId({
        project_score_id: created.id,
      });
      expect(fetched.id).toBe(created.id);

      const updated = yield* stack.deploy(
        Effect.gen(function* () {
          const project = yield* Braintrust.Project("Proj", { name: projectName });
          return yield* Braintrust.ProjectScore("Score", {
            project_id: project.id,
            name: "Helpfulness",
            score_type: "slider",
            description: "Updated score",
          });
        }),
      );
      expect(updated.id).toBe(created.id);
      expect(updated.description).toBe("Updated score");

      yield* stack.destroy();
    }).pipe(logLevel),
  {
    tags: ["provider:braintrust", "provider:braintrust:project-score", "live"],
    timeout: 90_000,
  },
);
