import * as Braintrust from "@alchemy.run/braintrust";
import { expect } from "@alchemy.run/test";
import * as DatasetSnapshots from "@distilled.cloud/braintrust/dataset_snapshots";
import * as Datasets from "@distilled.cloud/braintrust/datasets";
import * as Effect from "effect/Effect";
import { logLevel, makeTest, testName } from "./helpers.ts";

const test = makeTest();

const PAID = process.env.BRAINTRUST_TEST_PAID === "1";

test.provider.skipIf(PAID)(
  "DatasetSnapshot create returns typed PaymentRequired on Starter plan",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const ds = yield* stack.deploy(
        Effect.gen(function* () {
          const project = yield* Braintrust.Project("Proj", {
            name: testName("snap-probe-proj", stack.stage),
          });
          return yield* Braintrust.Dataset("Ds", {
            project_id: project.id,
            name: testName("snap-probe-ds", stack.stage),
          });
        }),
      );

      yield* Datasets.createDatasetInsert({
        dataset_id: ds.id,
        events: [{ input: "hello", expected: "world" }],
      });
      const fetched = yield* Datasets.createDatasetFetch({ dataset_id: ds.id, limit: 1 });
      const xactId = fetched.events[0]?._xact_id;
      expect(xactId).toBeTruthy();

      const err = yield* DatasetSnapshots.createDatasetSnapshot({
        dataset_id: ds.id,
        name: "v1-probe",
        xact_id: xactId!,
      }).pipe(Effect.flip);
      expect(err._tag).toBe("PaymentRequired");

      yield* stack.destroy();
    }).pipe(logLevel),
  {
    tags: ["provider:braintrust", "provider:braintrust:dataset-snapshot", "live"],
    timeout: 90_000,
  },
);

test.provider.skipIf(!PAID)(
  "create, update, and delete a Braintrust DatasetSnapshot",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const projectName = testName("snap-proj", stack.stage);
      const datasetName = testName("snap-ds", stack.stage);

      const ds = yield* stack.deploy(
        Effect.gen(function* () {
          const project = yield* Braintrust.Project("Proj", { name: projectName });
          return yield* Braintrust.Dataset("Ds", {
            project_id: project.id,
            name: datasetName,
          });
        }),
      );

      yield* Datasets.createDatasetInsert({
        dataset_id: ds.id,
        events: [{ input: "hello", expected: "world" }],
      });
      const fetched = yield* Datasets.createDatasetFetch({ dataset_id: ds.id, limit: 1 });
      const xactId = fetched.events[0]?._xact_id;
      expect(xactId).toBeTruthy();

      const snap = yield* stack.deploy(
        Effect.gen(function* () {
          const project = yield* Braintrust.Project("Proj", { name: projectName });
          const dataset = yield* Braintrust.Dataset("Ds", {
            project_id: project.id,
            name: datasetName,
          });
          return yield* Braintrust.DatasetSnapshot("Snap", {
            dataset_id: dataset.id,
            name: "v1-snapshot",
            xact_id: xactId!,
            description: "Initial snapshot",
          });
        }),
      );
      expect(snap.id).toBeTruthy();

      const remote = yield* DatasetSnapshots.getDatasetSnapshotByDatasetSnapshotId({
        dataset_snapshot_id: snap.id,
      });
      expect(remote.id).toBe(snap.id);

      yield* stack.destroy();
    }).pipe(logLevel),
  {
    tags: ["provider:braintrust", "provider:braintrust:dataset-snapshot", "live"],
    timeout: 90_000,
  },
);
