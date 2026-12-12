import * as Braintrust from "@alchemy.run/braintrust";
import { expect } from "@alchemy.run/test";
import * as Datasets from "@distilled.cloud/braintrust/datasets";
import * as Effect from "effect/Effect";
import { logLevel, makeTest, testName } from "./helpers.ts";

const test = makeTest();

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

test.provider(
  "moving a dataset replaces it and removes the old dataset",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const name = testName("moving", stack.stage);
      const deploy = (move: boolean) =>
        stack.deploy(
          Effect.gen(function* () {
            const a = yield* Braintrust.Project("A", { name: testName("source", stack.stage) });
            const b = yield* Braintrust.Project("B", { name: testName("target", stack.stage) });
            return yield* Braintrust.Dataset("Moving", { name, project_id: move ? b.id : a.id });
          }),
        );
      const before = yield* deploy(false);
      const after = yield* deploy(true);
      expect(after.id).not.toBe(before.id);
      expect(after.project_id).not.toBe(before.project_id);
      const old = yield* Datasets.getDataset({ project_id: before.project_id, dataset_name: name });
      expect(old.objects).toHaveLength(0);
      expect((yield* Datasets.getDatasetByDatasetId({ dataset_id: after.id })).project_id).toBe(
        after.project_id,
      );
    }).pipe(Effect.ensuring(stack.destroy().pipe(Effect.orDie)), logLevel),
  { tags: ["provider:braintrust", "provider:braintrust:dataset", "live"], timeout: 90000 },
);
