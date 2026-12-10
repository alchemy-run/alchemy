import * as ProjectAutomations from "@distilled.cloud/braintrust/project_automations";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { catchNotFound, ignoreNotFound } from "./internal.ts";
import type { Providers } from "./Providers.ts";

export type ProjectAutomationProps = ProjectAutomations.CreateProjectAutomationRequest;
export type ProjectAutomationAttrs = ProjectAutomations.ProjectAutomation;

export type ProjectAutomation = Resource<
  "Braintrust.ProjectAutomation",
  ProjectAutomationProps,
  ProjectAutomationAttrs,
  never,
  Providers
>;

/**
 * A Braintrust project automation — a rule that triggers webhooks, alerts, or
 * retention actions on logs, BTQL queries, or environment updates.
 *
 * Changing `project_id` replaces the project automation.
 *
 * @see https://www.braintrust.dev/docs/api-reference/project-automations/create-project-automation
 *
 * ### Creating a ProjectAutomation
 * ```typescript
 * const automation = yield* Braintrust.ProjectAutomation("ErrorAlert", {
 *   project_id: project.id,
 *   name: "High error rate alert",
 *   description: "Triggers when log errors spike",
 *   config: {
 *     event_type: "logs",
 *     btql_filter: "error IS NOT NULL",
 *     interval_seconds: 300,
 *     action: {
 *       type: "webhook",
 *       url: "https://example.com/webhooks/braintrust",
 *     },
 *   },
 * });
 * ```
 *
 * @resource
 * @product Project
 */
export const ProjectAutomation = Resource<ProjectAutomation>("Braintrust.ProjectAutomation");

export const ProjectAutomationProvider = () =>
  Provider.effect(
    ProjectAutomation,
    Effect.gen(function* () {
      const create = yield* ProjectAutomations.createProjectAutomation;
      const get = yield* ProjectAutomations.getProjectAutomationByProjectAutomationId;
      const update = yield* ProjectAutomations.updateProjectAutomation;
      const del = yield* ProjectAutomations.deleteProjectAutomation;

      return {
        stables: ["id", "project_id", "created"],
        diff: Effect.fn(function* ({ olds, news }) {
          if (!isResolved(news)) return undefined;
          if (olds.project_id !== news.project_id) {
            return { action: "replace" } as const;
          }
        }),
        list: () =>
          Stream.runCollect(ProjectAutomations.getProjectAutomation.items({})).pipe(
            Effect.map((chunk) => Array.from(chunk)),
          ),
        read: Effect.fn(function* ({ olds, output, previous }) {
          if (output?.id) {
            return yield* get({ project_automation_id: output.id }).pipe(catchNotFound);
          }
          if (olds?.name && olds.project_id) {
            const existing = yield* ProjectAutomations.getProjectAutomation
              .items({
                project_automation_name: olds.name,
              })
              .pipe(
                Stream.filter((a) => a.name === olds.name && a.project_id === olds.project_id),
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
            ? yield* get({ project_automation_id: output.id }).pipe(catchNotFound)
            : undefined;

          if (observed === undefined) {
            return yield* create(news);
          }

          return yield* update({
            project_automation_id: observed.id,
            name: news.name,
            description: news.description,
            config: news.config as ProjectAutomations.UpdateProjectAutomationRequestConfig,
          });
        }),
        delete: Effect.fn(function* ({ output }) {
          yield* del({ project_automation_id: output.id }).pipe(ignoreNotFound);
        }),
      };
    }),
  );
