import * as ProjectScores from "@distilled.cloud/braintrust/project_scores";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { catchNotFound, ignoreNotFound } from "./internal.ts";
import type { Providers } from "./Providers.ts";

export type ProjectScoreProps = ProjectScores.CreateProjectScoreRequest;
export type ProjectScoreAttrs = ProjectScores.ProjectScore;

export type ProjectScore = Resource<
  "Braintrust.ProjectScore",
  ProjectScoreProps,
  ProjectScoreAttrs,
  never,
  Providers
>;

/**
 * A Braintrust project score — a human-review or automated scoring definition
 * (slider, categorical, weighted, minimum, maximum, or online) configured on a
 * project.
 *
 * Changing `project_id` replaces the project score.
 *
 * @see https://www.braintrust.dev/docs/api-reference/project-scores/create-project-score
 *
 * ### Creating a ProjectScore
 * ```typescript
 * const score = yield* Braintrust.ProjectScore("HelpfulnessScore", {
 *   project_id: project.id,
 *   name: "Helpfulness",
 *   score_type: "slider",
 *   description: "Rates how helpful the assistant response is",
 * });
 * ```
 *
 * @resource
 * @product Project
 */
export const ProjectScore = Resource<ProjectScore>("Braintrust.ProjectScore");

export const ProjectScoreProvider = () =>
  Provider.effect(
    ProjectScore,
    Effect.gen(function* () {
      const create = yield* ProjectScores.createProjectScore;
      const get = yield* ProjectScores.getProjectScoreByProjectScoreId;
      const update = yield* ProjectScores.updateProjectScore;
      const del = yield* ProjectScores.deleteProjectScore;

      return {
        stables: ["id", "project_id", "created"],
        diff: Effect.fn(function* ({ olds, news }) {
          if (!isResolved(news)) return undefined;
          if (olds.project_id !== news.project_id) {
            return { action: "replace" } as const;
          }
        }),
        list: () =>
          Stream.runCollect(ProjectScores.getProjectScore.items({})).pipe(
            Effect.map((chunk) => Array.from(chunk)),
          ),
        read: Effect.fn(function* ({ olds, output, previous }) {
          if (output?.id) {
            return yield* get({ project_score_id: output.id }).pipe(catchNotFound);
          }
          if (olds?.name && olds.project_id) {
            const existing = yield* ProjectScores.getProjectScore({
              project_score_name: olds.name,
              project_id: olds.project_id,
              limit: 10,
            }).pipe(
              Effect.map((res) => res.objects.find((s) => s.name === olds.name)),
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
            ? yield* get({ project_score_id: output.id }).pipe(catchNotFound)
            : undefined;

          if (observed === undefined) {
            return yield* create(news);
          }

          return yield* update({
            project_score_id: observed.id,
            name: news.name,
            description: news.description,
            score_type: news.score_type,
            categories: news.categories,
            config: news.config,
          });
        }),
        delete: Effect.fn(function* ({ output }) {
          yield* del({ project_score_id: output.id }).pipe(ignoreNotFound);
        }),
      };
    }),
  );
