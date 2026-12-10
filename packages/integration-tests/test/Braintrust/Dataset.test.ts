import * as Braintrust from "@alchemy.run/braintrust";
import { expect } from "@alchemy.run/test";
import * as Datasets from "@distilled.cloud/braintrust/datasets";
import * as Effect from "effect/Effect";
import { logLevel, test, testName } from "./helpers.ts";

test.provider(
  "create, update, and delete a Braintrust Dataset",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const projectName = testName("ds-proj", stack.stage);
      const datasetName = testName("dataset", stack.stage);

      const created = yield* stack.deploy(
        Effect.gen(function* () {
          const project = yield* Braintrust.Project("Proj", { name: projectName });
          return yield* Braintrust.Dataset("Ds", {
            project_id: project.id,
            name: datasetName,
            description: "Initial dataset",
          });
        }),
      );
      expect(created.id).toBeTruthy();
      expect(created.name).toBe(datasetName);

      const fetched = yield* Datasets.getDatasetByDatasetId({ dataset_id: created.id });
      expect(fetched.id).toBe(created.id);

      const updated = yield* stack.deploy(
        Effect.gen(function* () {
          const project = yield* Braintrust.Project("Proj", { name: projectName });
          return yield* Braintrust.Dataset("Ds", {
            project_id: project.id,
            name: datasetName,
            description: "Updated dataset",
          });
        }),
      );
      expect(updated.id).toBe(created.id);
      expect(updated.description).toBe("Updated dataset");

      yield* stack.destroy();
    }).pipe(logLevel),
  {
    tags: ["provider:braintrust", "provider:braintrust:dataset", "live"],
    timeout: 90_000,
  },
);
