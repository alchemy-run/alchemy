import type * as datasetsApi from "@distilled.cloud/braintrust/datasets";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { Dataset } from "./Dataset.ts";

/** Braintrust's `createDatasetRestorePreview` request, without `dataset_id`. */
export interface PreviewDatasetRestoreRequest extends Omit<
  datasetsApi.CreateDatasetRestorePreviewRequest,
  "dataset_id"
> {}

/** Preview restoring a Braintrust dataset to an earlier version: how many records it would restore and delete. */
export type PreviewDatasetRestoreClient = (
  request: PreviewDatasetRestoreRequest,
) => Effect.Effect<
  datasetsApi.DatasetRestorePreviewResponse,
  datasetsApi.CreateDatasetRestorePreviewError,
  RuntimeContext
>;

/**
 * Preview restoring a Braintrust dataset to an earlier version: how many
 * records it would restore and delete. Calls take no `dataset_id`: the
 * dataset is fixed by `PreviewDatasetRestore(dataset)`.
 *
 * The host gets its own Braintrust service account and token, with `read` on
 * `dataset` for this dataset only. Braintrust has no workload identity, so
 * the token is created at deploy and bound into the host as a secret;
 * destroying the host revokes it.
 *
 * ### Previewing a restore
 * **Example:** PreviewDatasetRestore from a Worker
 * ```typescript
 * export default class Api extends Cloudflare.Worker<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const project = yield* Braintrust.Project("Support", {});
 *     const dataset = yield* Braintrust.Dataset("Tickets", { projectId: project.projectId });
 *     const previewRestore = yield* Braintrust.PreviewDatasetRestore(dataset);
 *
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const request = yield* HttpServerRequest;
 *         const { version } = (yield* request.json) as { version: string };
 *         const preview = yield* previewRestore({ version });
 *         return yield* HttpServerResponse.json(preview);
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Braintrust.PreviewDatasetRestoreHttp)),
 * ) {}
 * ```
 *
 * @binding
 * @product Dataset
 */
export interface PreviewDatasetRestore extends Binding.Service<
  PreviewDatasetRestore,
  "Braintrust.PreviewDatasetRestore",
  (dataset: Dataset) => Effect.Effect<PreviewDatasetRestoreClient>
> {}

export const PreviewDatasetRestore = Binding.Service<PreviewDatasetRestore>(
  "Braintrust.PreviewDatasetRestore",
);
