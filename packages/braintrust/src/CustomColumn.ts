import * as CustomColumns from "@distilled.cloud/braintrust/custom_columns";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import { catchNotFound, ignoreNotFound } from "./internal.ts";
import type { Providers } from "./Providers.ts";

export interface CustomColumnProps extends Omit<
  CustomColumns.PostCustomColumnRequest,
  "variant" | "object_type"
> {
  /** Object that scopes the column. */
  readonly object_type: CustomColumns.CustomColumn["object_type"];
  /** Table variant to display this column on. */
  readonly variant?: CustomColumns.CustomColumnVariant;
}
export type CustomColumnAttrs = CustomColumns.CustomColumn;

export type CustomColumn = Resource<
  "Braintrust.CustomColumn",
  CustomColumnProps,
  CustomColumnAttrs,
  never,
  Providers
>;

/**
 * A Braintrust custom column — a computed BTQL expression column attached to
 * logs or experiments for a project.
 *
 * Changing `object_type`, `object_id`, `subtype`, or `variant` replaces the
 * custom column.
 *
 * @see https://www.braintrust.dev/docs/api-reference/custom-columns/create-custom-column
 *
 * ### Creating a CustomColumn
 * ```typescript
 * const column = yield* Braintrust.CustomColumn("TotalTokens", {
 *   object_type: "project",
 *   object_id: project.id,
 *   subtype: "project_log",
 *   name: "Total Tokens",
 *   expr: "metrics.prompt_tokens + metrics.completion_tokens",
 * });
 * ```
 *
 * @resource
 * @product Project
 */
export const CustomColumn = Resource<CustomColumn>("Braintrust.CustomColumn");

export const CustomColumnProvider = () =>
  Provider.effect(
    CustomColumn,
    Effect.gen(function* () {
      const create = yield* CustomColumns.postCustomColumn;
      const list = yield* CustomColumns.getCustomColumn;
      const update = yield* CustomColumns.patchCustomColumnId;
      const del = yield* CustomColumns.deleteCustomColumnId;

      const findById = (
        id: string,
        object_type: CustomColumns.GetCustomColumnRequest["object_type"],
        object_id: string,
        subtype?: CustomColumns.GetCustomColumnRequestSubtype,
        variant?: CustomColumns.CustomColumnVariant,
      ) =>
        list({ object_type, object_id, subtype, variant }).pipe(
          Effect.map((res) => res.objects.find((c) => c.id === id)),
          catchNotFound,
        );

      return {
        stables: ["id", "object_type", "object_id", "subtype", "variant", "created"],
        diff: Effect.fn(function* ({ olds, news }) {
          if (!isResolved(news)) return undefined;
          if (
            olds.object_type !== news.object_type ||
            olds.object_id !== news.object_id ||
            olds.subtype !== news.subtype ||
            olds.variant !== news.variant
          ) {
            return { action: "replace", deleteFirst: true } as const;
          }
        }),
        read: Effect.fn(function* ({ olds, output, previous }) {
          if (output?.id) {
            return yield* findById(
              output.id,
              output.object_type,
              output.object_id,
              output.subtype,
              output.variant,
            );
          }
          if (olds?.name && olds.object_type && olds.object_id) {
            const existing = yield* list({
              object_type: olds.object_type,
              object_id: olds.object_id,
              subtype: olds.subtype,
              variant: olds.variant,
            }).pipe(
              Effect.map((res) => res.objects.find((c) => c.name === olds.name)),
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
            ? yield* findById(
                output.id,
                news.object_type,
                news.object_id,
                news.subtype,
                news.variant,
              )
            : undefined;

          if (observed === undefined) {
            return yield* create(news);
          }

          return yield* update({
            column_id: observed.id,
            name: news.name,
            expr: news.expr,
          });
        }),
        delete: Effect.fn(function* ({ output }) {
          yield* del({ column_id: output.id }).pipe(ignoreNotFound);
        }),
      };
    }),
  );
