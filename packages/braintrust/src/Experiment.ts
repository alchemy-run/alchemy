import * as Experiments from "@distilled.cloud/braintrust/experiments";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { catchNotFound, ignoreNotFound } from "./internal.ts";
import type { Providers } from "./Providers.ts";

export type ExperimentProps = Experiments.CreateExperimentRequest;
export type ExperimentAttrs = Experiments.Experiment;

export interface ExperimentLookup {
  /** Experiment ID to look up. */
  readonly id?: string;
  /** Experiment name to look up. */
  readonly name?: string;
  /** Project ID containing the experiment. */
  readonly project_id?: string;
}

export type Experiment = Resource<
  "Braintrust.Experiment",
  ExperimentProps,
  ExperimentAttrs,
  never,
  Providers,
  ExperimentLookup
>;

/**
 * A Braintrust experiment — an evaluation run recording inputs, outputs,
 * expected values, and scores inside a project.
 *
 * Changing `project_id` replaces the experiment.
 *
 * @see https://www.braintrust.dev/docs/api-reference/experiments/create-experiment
 *
 * ### Creating an Experiment
 * ```typescript
 * const experiment = yield* Braintrust.Experiment("BaselineEval", {
 *   project_id: project.id,
 *   name: "gpt-4o-baseline",
 *   description: "Baseline evaluation run",
 * });
 * ```
 *
 * @resource
 * @product Experiment
 */
export const Experiment = Resource<Experiment>("Braintrust.Experiment");

export const ExperimentProvider = () =>
  Provider.effect(
    Experiment,
    Effect.gen(function* () {
      const create = yield* Experiments.createExperiment;
      const get = yield* Experiments.getExperimentByExperimentId;
      const update = yield* Experiments.updateExperiment;
      const del = yield* Experiments.deleteExperiment;

      return {
        stables: ["id", "project_id", "created"],
        diff: Effect.fn(function* ({ olds, news }) {
          if (!isResolved(news)) return undefined;
          if (olds.project_id !== news.project_id) {
            return { action: "replace" } as const;
          }
        }),
        list: () =>
          Stream.runCollect(Experiments.getExperiment.items({})).pipe(
            Effect.map((chunk) => Array.from(chunk)),
          ),
        lookup: Effect.fn(function* (query) {
          if (query.id) {
            return yield* get({ experiment_id: query.id }).pipe(catchNotFound);
          }
          if (query.name) {
            const items = yield* Stream.runCollect(
              Experiments.getExperiment.items({
                experiment_name: query.name,
                project_id: query.project_id,
              }),
            );
            return Array.from(items).find((e) => e.name === query.name);
          }
          return undefined;
        }),
        read: Effect.fn(function* ({ olds, output, previous }) {
          if (output?.id) {
            return yield* get({ experiment_id: output.id }).pipe(catchNotFound);
          }
          if (olds?.name && olds?.project_id) {
            const existing = yield* Experiments.getExperiment({
              experiment_name: olds.name,
              project_id: olds.project_id,
              limit: 10,
            }).pipe(
              Effect.map((res) => res.objects.find((e) => e.name === olds.name)),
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
            ? yield* get({ experiment_id: output.id }).pipe(catchNotFound)
            : undefined;

          if (observed === undefined) {
            return yield* create(news);
          }

          return yield* update({
            experiment_id: observed.id,
            name: news.name,
            description: news.description,
            public: news.public,
            metadata: news.metadata,
            tags: news.tags,
            repo_info: news.repo_info,
            base_exp_id: news.base_exp_id,
            dataset_id: news.dataset_id,
            dataset_version: news.dataset_version,
            internal_metadata: news.internal_metadata,
            parameters_id: news.parameters_id,
            parameters_version: news.parameters_version,
          });
        }),
        delete: Effect.fn(function* ({ output }) {
          yield* del({ experiment_id: output.id }).pipe(ignoreNotFound);
        }),
      };
    }),
  );
