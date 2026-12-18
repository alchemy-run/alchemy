import * as Braintrust from "@alchemy.run/braintrust";
import { expect } from "@alchemy.run/test";
import * as Experiments from "@distilled.cloud/braintrust/experiments";
import * as Effect from "effect/Effect";
import { logLevel, makeTest, testName } from "./helpers.ts";

const test = makeTest();

test.provider(
  "create, update, and delete a Braintrust Experiment",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const projectName = testName("exp-proj", stack.stage);
      const expName = testName("experiment", stack.stage);

      const created = yield* stack.deploy(
        Effect.gen(function* () {
          const project = yield* Braintrust.Project("Proj", { name: projectName });
          return yield* Braintrust.Experiment("Exp", {
            project_id: project.id,
            name: expName,
            description: "Initial experiment",
          });
        }),
      );
      expect(created.id).toBeTruthy();

      const fetched = yield* Experiments.getExperimentByExperimentId({
        experiment_id: created.id,
      });
      expect(fetched.id).toBe(created.id);

      const updated = yield* stack.deploy(
        Effect.gen(function* () {
          const project = yield* Braintrust.Project("Proj", { name: projectName });
          return yield* Braintrust.Experiment("Exp", {
            project_id: project.id,
            name: expName,
            description: "Updated experiment",
            public: false,
            metadata: { env: "test" },
          });
        }),
      );
      expect(updated.id).toBe(created.id);
      expect(updated.description).toBe("Updated experiment");
      expect(updated.public).toBe(false);

      yield* stack.destroy();

      const gone = yield* Experiments.getExperimentByExperimentId({
        experiment_id: created.id,
      }).pipe(Effect.catchTag(["ResourceInaccessible", "NotFound"], () => Effect.undefined));
      expect(gone).toBeUndefined();
    }).pipe(logLevel),
  {
    tags: ["provider:braintrust", "provider:braintrust:experiment", "live"],
    timeout: 90_000,
  },
);
