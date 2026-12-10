import * as Datasets from "@distilled.cloud/braintrust/datasets";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { catchNotFound, ignoreNotFound } from "./internal.ts";
import type { Providers } from "./Providers.ts";

export type DatasetProps = Datasets.CreateDatasetRequest;
export type DatasetAttrs = Datasets.Dataset;

export interface DatasetLookup {
  /** Dataset ID to look up. */
  readonly id?: string;
  /** Dataset name to look up. */
  readonly name?: string;
  /** Project ID containing the dataset. */
  readonly project_id?: string;
}

export type Dataset = Resource<
  "Braintrust.Dataset",
  DatasetProps,
  DatasetAttrs,
  never,
  Providers,
  DatasetLookup
>;

/**
 * A Braintrust dataset — a versioned collection of input/expected records used
 * to drive evaluations and benchmarks.
 *
 * Changing `project_id` replaces the dataset.
 *
 * @see https://www.braintrust.dev/docs/api-reference/datasets/create-dataset
 *
 * ### Creating a Dataset
 * ```typescript
 * const dataset = yield* Braintrust.Dataset("EvalDataset", {
 *   project_id: project.id,
 *   name: "golden-qa",
 *   description: "Golden question/answer pairs",
 * });
 * ```
 *
 * @resource
 * @product Dataset
 */
export const Dataset = Resource<Dataset>("Braintrust.Dataset");

export const DatasetProvider = () =>
  Provider.effect(
    Dataset,
    Effect.gen(function* () {
      const create = yield* Datasets.createDataset;
      const get = yield* Datasets.getDatasetByDatasetId;
      const update = yield* Datasets.updateDataset;
      const del = yield* Datasets.deleteDataset;

      return {
        stables: ["id", "project_id", "created"],
        diff: Effect.fn(function* ({ olds, news }) {
          if (!isResolved(news)) return undefined;
          if (olds.project_id !== news.project_id) {
            return { action: "replace" } as const;
          }
        }),
        list: () =>
          Stream.runCollect(Datasets.getDataset.items({})).pipe(
            Effect.map((chunk) => Array.from(chunk)),
          ),
        lookup: Effect.fn(function* (query) {
          if (query.id) {
            return yield* get({ dataset_id: query.id }).pipe(catchNotFound);
          }
          if (query.name) {
            const items = yield* Stream.runCollect(
              Datasets.getDataset.items({
                dataset_name: query.name,
                project_id: query.project_id,
              }),
            );
            return Array.from(items).find((d) => d.name === query.name);
          }
          return undefined;
        }),
        read: Effect.fn(function* ({ olds, output, previous }) {
          if (output?.id) {
            return yield* get({ dataset_id: output.id }).pipe(catchNotFound);
          }
          if (olds?.name && olds?.project_id) {
            const existing = yield* Datasets.getDataset({
              dataset_name: olds.name,
              project_id: olds.project_id,
              limit: 10,
            }).pipe(
              Effect.map((res) => res.objects.find((d) => d.name === olds.name)),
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
            ? yield* get({ dataset_id: output.id }).pipe(catchNotFound)
            : undefined;

          if (observed === undefined) {
            return yield* create(news);
          }

          return yield* update({
            dataset_id: observed.id,
            name: news.name,
            description: news.description,
            tags: news.tags,
            metadata: news.metadata,
          });
        }),
        delete: Effect.fn(function* ({ output }) {
          yield* del({ dataset_id: output.id }).pipe(ignoreNotFound);
        }),
      };
    }),
  );
