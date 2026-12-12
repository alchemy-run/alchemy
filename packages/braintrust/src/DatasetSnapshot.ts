import * as DatasetSnapshots from "@distilled.cloud/braintrust/dataset_snapshots";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { catchNotFound, ignoreNotFound } from "./internal.ts";
import type { Providers } from "./Providers.ts";

export type DatasetSnapshotProps = DatasetSnapshots.CreateDatasetSnapshotRequest;
export type DatasetSnapshotAttrs = DatasetSnapshots.DatasetSnapshot;

export type DatasetSnapshot = Resource<
  "Braintrust.DatasetSnapshot",
  DatasetSnapshotProps,
  DatasetSnapshotAttrs,
  never,
  Providers
>;

/**
 * A named snapshot pinning a Braintrust dataset at a specific transaction ID
 * (`xact_id`).
 *
 * Changing `dataset_id` or `xact_id` replaces the snapshot.
 *
 * @see https://www.braintrust.dev/docs/api-reference/dataset-snapshots/create-dataset-snapshot
 *
 * ### Creating a DatasetSnapshot
 * ```typescript
 * const snapshot = yield* Braintrust.DatasetSnapshot("V1Snapshot", {
 *   dataset_id: dataset.id,
 *   name: "v1-release",
 *   xact_id: "1000192656880881099",
 *   description: "Frozen benchmark for v1",
 * });
 * ```
 *
 * @resource
 * @product Dataset
 */
export const DatasetSnapshot = Resource<DatasetSnapshot>("Braintrust.DatasetSnapshot");

export const DatasetSnapshotProvider = () =>
  Provider.effect(
    DatasetSnapshot,
    Effect.gen(function* () {
      const create = yield* DatasetSnapshots.createDatasetSnapshot;
      const get = yield* DatasetSnapshots.getDatasetSnapshotByDatasetSnapshotId;
      const update = yield* DatasetSnapshots.updateDatasetSnapshot;
      const del = yield* DatasetSnapshots.deleteDatasetSnapshot;

      return {
        stables: ["id", "dataset_id", "xact_id", "created"],
        diff: Effect.fn(function* ({ olds, news }) {
          if (!isResolved(news)) return undefined;
          if (olds.dataset_id !== news.dataset_id || olds.xact_id !== news.xact_id) {
            return { action: "replace", deleteFirst: true } as const;
          }
        }),
        list: () =>
          Stream.runCollect(DatasetSnapshots.getDatasetSnapshot.items({})).pipe(
            Effect.map((chunk) => Array.from(chunk)),
          ),
        read: Effect.fn(function* ({ olds, output, previous }) {
          if (output?.id) {
            return yield* get({ dataset_snapshot_id: output.id }).pipe(catchNotFound);
          }
          if (olds?.name && olds.dataset_id) {
            const existing = yield* DatasetSnapshots.getDatasetSnapshot
              .items({
                dataset_snapshot_name: olds.name,
              })
              .pipe(
                Stream.filter((s) => s.name === olds.name && s.dataset_id === olds.dataset_id),
                Stream.runHead,
                Effect.map(Option.getOrUndefined),
                catchNotFound,
              );
            if (existing) {
              return existing.id === previous?.id ? existing : Unowned(existing);
            }
          }
          return undefined;
        }),
        reconcile: Effect.fn(function* ({ news, output }) {
          const observed = output?.id
            ? yield* get({ dataset_snapshot_id: output.id }).pipe(catchNotFound)
            : undefined;

          if (observed === undefined) {
            return yield* create(news);
          }

          return yield* update({
            dataset_snapshot_id: observed.id,
            name: news.name,
            description: news.description,
          });
        }),
        delete: Effect.fn(function* ({ output }) {
          yield* del({ dataset_snapshot_id: output.id }).pipe(ignoreNotFound);
        }),
      };
    }),
  );
