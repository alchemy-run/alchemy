import * as datasetSnapshotsApi from "@distilled.cloud/braintrust/dataset_snapshots";
import { unownedUnlessPrevious } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { braintrustName, confirmDeleted, isGeneratedName, sameName } from "./internal/Ownership.ts";
import type { Providers } from "./Providers.ts";

export interface DatasetSnapshotProps {
  /**
   * Id of the dataset the snapshot belongs to, e.g. `dataset.datasetId`.
   * Changing it replaces the snapshot.
   */
  datasetId: string;
  /**
   * Transaction id of the dataset version to pin, as returned in the
   * `_xact_id` of the dataset's records. Changing it replaces the
   * snapshot.
   */
  xactId: string;
  /**
   * Snapshot name, unique within the dataset. If omitted, a unique name is
   * generated from the stack, stage and logical ID. Renaming updates the
   * snapshot in place.
   */
  name?: string;
  /** Textual description of the snapshot. Removing it clears the description. */
  description?: string;
}

export interface DatasetSnapshotAttributes {
  /** Unique identifier of the dataset snapshot. */
  datasetSnapshotId: string;
  /** Id of the dataset the snapshot belongs to. */
  datasetId: string;
  /** Transaction id of the pinned dataset version. */
  xactId: string;
  /** Snapshot name. */
  name: string;
  /** Textual description of the snapshot. */
  description: string | undefined;
  /** When the snapshot was created (ISO 8601). */
  created: string | undefined;
}

export type DatasetSnapshot = Resource<
  "Braintrust.DatasetSnapshot",
  DatasetSnapshotProps,
  DatasetSnapshotAttributes,
  never,
  Providers,
  DatasetSnapshotLookup
>;

/**
 * Props for {@link DatasetSnapshot.lookup}: find a snapshot this stack
 * doesn't manage by its dataset and name.
 */
export interface DatasetSnapshotLookup {
  /** Id of the dataset the snapshot belongs to. */
  datasetId: string;
  /** Snapshot name. */
  name: string;
}

/**
 * A Braintrust dataset snapshot: a named, pinned version of a dataset that
 * experiments can run against while the dataset keeps changing. See
 * [Datasets](https://www.braintrust.dev/docs/guides/datasets).
 *
 * Snapshots carry no labels Alchemy can use for ownership, so a snapshot
 * found under an explicit `name` with no prior state is refused unless
 * adopted.
 *
 * :::caution
 * Changing `datasetId` or `xactId` replaces the snapshot. A new `xactId`
 * deletes the old snapshot before creating the new one, because both would
 * hold the same name in the same dataset.
 * :::
 *
 * ### Creating a Dataset Snapshot
 * **Example:** Pin a dataset version
 * ```typescript
 * const project = yield* Braintrust.Project("Support", {});
 * const dataset = yield* Braintrust.Dataset("Tickets", {
 *   projectId: project.projectId,
 * });
 * const snapshot = yield* Braintrust.DatasetSnapshot("Release", {
 *   datasetId: dataset.datasetId,
 *   name: "v1",
 *   xactId: "1000196022104685824",
 *   description: "Tickets reviewed for the v1 release",
 * });
 * ```
 *
 * ### Looking up an existing snapshot
 * **Example:** Reference a snapshot made in the Braintrust UI
 * ```typescript
 * const project = Braintrust.Project.lookup({ name: "My Project" });
 * const dataset = Braintrust.Dataset.lookup({
 *   projectId: project.projectId,
 *   name: "Golden tickets",
 * });
 * const snapshot = Braintrust.DatasetSnapshot.lookup({
 *   datasetId: dataset.datasetId,
 *   name: "v1",
 * });
 * ```
 *
 * @resource
 * @product Dataset Snapshot
 */
export const DatasetSnapshot = Resource<DatasetSnapshot>("Braintrust.DatasetSnapshot");

const toAttributes = (
  snapshot: datasetSnapshotsApi.DatasetSnapshot,
): DatasetSnapshotAttributes => ({
  datasetSnapshotId: snapshot.id,
  datasetId: snapshot.dataset_id,
  xactId: snapshot.xact_id,
  name: snapshot.name,
  description: snapshot.description ?? undefined,
  created: snapshot.created ?? undefined,
});

const getById = (datasetSnapshotId: string) =>
  datasetSnapshotsApi
    .getDatasetSnapshotByDatasetSnapshotId({ dataset_snapshot_id: datasetSnapshotId })
    .pipe(Effect.catchTag("ResourceInaccessible", () => Effect.undefined));

// The list takes no dataset filter; filter by dataset client-side.
const findByName = (datasetId: string, name: string) =>
  datasetSnapshotsApi.getDatasetSnapshot.items({ dataset_snapshot_name: name }).pipe(
    Stream.filter((snapshot) => snapshot.dataset_id === datasetId && snapshot.name === name),
    Stream.runHead,
    Effect.map(Option.getOrUndefined),
  );

export const DatasetSnapshotProvider = () =>
  Provider.effect(
    DatasetSnapshot,
    Effect.gen(function* () {
      return {
        stables: ["datasetSnapshotId", "datasetId", "xactId"],
        diff: Effect.fn(function* ({ news, olds, output }) {
          if ("datasetId" in news && "xactId" in news) {
            // An id that resolves only at apply may name a new parent or the
            // same one, and apply doesn't diff again, so the move is planned
            // as a replace now.
            if (!isResolved(news.datasetId)) {
              return { action: "replace", deleteFirst: sameName(news.name, olds.name) } as const;
            }
            // Compared before the other props resolve: with one unresolved,
            // the engine plans an update, which would create the object in the
            // new parent and leave the old one behind.
            if (news.datasetId !== olds.datasetId) return { action: "replace" } as const;
            // A version is immutable. Under the same name in the same dataset,
            // creating first would collide: Braintrust renames the new
            // snapshot, and renaming it back fails.
            if (!isResolved(news.xactId)) {
              return { action: "replace", deleteFirst: sameName(news.name, olds.name) } as const;
            }
            // An adoption's `olds` are the new props; `output` is what it found.
            if (news.xactId !== (output?.xactId ?? olds.xactId)) {
              return { action: "replace", deleteFirst: sameName(news.name, olds.name) } as const;
            }
          }
        }),
        lookup: Effect.fn(function* ({ datasetId, name }) {
          const snapshot = yield* findByName(datasetId, name);
          return snapshot ? toAttributes(snapshot) : undefined;
        }),
        read: Effect.fn(function* ({ id, olds, output, previous }) {
          if (output) {
            const snapshot = yield* getById(output.datasetSnapshotId);
            return snapshot ? toAttributes(snapshot) : undefined;
          }
          const name = yield* braintrustName(id, olds.name);
          const snapshot = yield* findByName(olds.datasetId, name);
          if (!snapshot) return undefined;
          const attrs = toAttributes(snapshot);
          // A generated name carries this instance's suffix, so it is ours.
          return olds.name === undefined
            ? attrs
            : unownedUnlessPrevious(attrs, previous, "datasetSnapshotId");
        }),
        reconcile: Effect.fn(function* ({ id, news, output, session }) {
          const name = yield* braintrustName(id, news.name);

          // Observe — by id once we have one (it survives renames), else by
          // name. The version is immutable, so only a snapshot of the
          // desired version counts.
          const cached = output ? yield* getById(output.datasetSnapshotId) : undefined;
          let snapshot =
            (cached?.dataset_id === news.datasetId ? cached : undefined) ??
            (yield* findByName(news.datasetId, name));
          if (snapshot && snapshot.xact_id !== news.xactId) snapshot = undefined;

          // Ensure — POST returns the existing snapshot of the same name and
          // version unchanged, so a concurrent create converges on one.
          if (!snapshot) {
            yield* session.note(`Creating dataset snapshot ${name}...`);
            snapshot = yield* datasetSnapshotsApi.createDatasetSnapshot({
              dataset_id: news.datasetId,
              name,
              xact_id: news.xactId,
              description: news.description,
            });
          }

          // Sync — PATCH only the fields that differ from what is deployed.
          // `null` clears the description.
          const update: Omit<
            datasetSnapshotsApi.UpdateDatasetSnapshotRequest,
            "dataset_snapshot_id"
          > = {};
          if (snapshot.name !== name) update.name = name;
          if ((snapshot.description ?? undefined) !== news.description) {
            update.description = news.description ?? null;
          }
          if (Object.keys(update).length > 0) {
            yield* session.note(`Updating dataset snapshot ${name}...`);
            snapshot = yield* datasetSnapshotsApi.updateDatasetSnapshot({
              dataset_snapshot_id: snapshot.id,
              ...update,
            });
          }

          return toAttributes(snapshot);
        }),
        delete: Effect.fn(function* ({ output }) {
          yield* datasetSnapshotsApi
            .deleteDatasetSnapshot({ dataset_snapshot_id: output.datasetSnapshotId })
            .pipe(
              Effect.catchTag("ResourceInaccessible", () =>
                confirmDeleted(
                  "dataset snapshot",
                  output.datasetSnapshotId,
                  getById(output.datasetSnapshotId),
                ),
              ),
            );
        }),
        list: Effect.fn(function* () {
          const snapshots = yield* Stream.runCollect(
            datasetSnapshotsApi.getDatasetSnapshot.items({}),
          );
          return snapshots.filter((snapshot) => isGeneratedName(snapshot.name)).map(toAttributes);
        }),
      };
    }),
  );
