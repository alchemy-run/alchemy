import * as Views from "@distilled.cloud/braintrust/views";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { catchNotFound, ignoreNotFound } from "./internal.ts";
import type { Providers } from "./Providers.ts";

export interface ViewProps extends Omit<Views.CreateViewRequest, "deleted_at"> {
  /** Whether the view is starred in the UI. */
  readonly starred?: boolean;
}
export type ViewAttrs = Views.View;

export type View = Resource<"Braintrust.View", ViewProps, ViewAttrs, never, Providers>;

/**
 * A Braintrust saved view — a persisted table/filter/column configuration
 * attached to a project, dataset, experiment, or other Braintrust object.
 *
 * Changing `object_type` or `object_id` replaces the view.
 *
 * @see https://www.braintrust.dev/docs/api-reference/views/create-view
 *
 * ### Creating a View
 * ```typescript
 * const view = yield* Braintrust.View("SlowTraces", {
 *   object_type: "project",
 *   object_id: project.id,
 *   view_type: "logs",
 *   name: "Slow traces",
 * });
 * ```
 *
 * @resource
 * @product View
 */
export const View = Resource<View>("Braintrust.View");

export const ViewProvider = () =>
  Provider.effect(
    View,
    Effect.gen(function* () {
      const create = yield* Views.createView;
      const get = yield* Views.getViewByViewId;
      const update = yield* Views.updateView;
      const del = yield* Views.deleteView;

      return {
        stables: ["id", "object_type", "object_id", "created"],
        diff: Effect.fn(function* ({ olds, news }) {
          if (!isResolved(news)) return undefined;
          if (olds.object_type !== news.object_type || olds.object_id !== news.object_id) {
            return { action: "replace" } as const;
          }
        }),
        read: Effect.fn(function* ({ olds, output, previous }) {
          if (output?.id) {
            return yield* get({
              view_id: output.id,
              object_type: output.object_type,
              object_id: output.object_id,
            }).pipe(catchNotFound);
          }
          if (olds?.name && olds.object_type && olds.object_id) {
            const existing = yield* Views.getView
              .items({
                object_type: olds.object_type,
                object_id: olds.object_id,
                view_name: olds.name,
              })
              .pipe(
                Stream.filter(
                  (v) =>
                    v.name === olds.name &&
                    v.object_type === olds.object_type &&
                    v.object_id === olds.object_id,
                ),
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
            ? yield* get({
                view_id: output.id,
                object_type: news.object_type,
                object_id: news.object_id,
              }).pipe(catchNotFound)
            : undefined;

          let current = observed;
          if (current === undefined) {
            const { starred: _starred, ...createProps } = news;
            current = yield* create(createProps);
          }

          if (observed !== undefined || news.starred !== undefined) {
            current = yield* update({
              view_id: current.id,
              object_type: news.object_type,
              object_id: news.object_id,
              view_type: news.view_type,
              name: news.name,
              description: news.description,
              starred: news.starred,
              view_data: news.view_data,
              options: news.options,
              user_id: news.user_id,
            });
          }

          return current;
        }),
        delete: Effect.fn(function* ({ output }) {
          yield* del({
            view_id: output.id,
            object_type: output.object_type,
            object_id: output.object_id,
          }).pipe(ignoreNotFound);
        }),
      };
    }),
  );
