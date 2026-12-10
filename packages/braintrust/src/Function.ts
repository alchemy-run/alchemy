import * as Functions from "@distilled.cloud/braintrust/functions";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { catchNotFound, ignoreNotFound } from "./internal.ts";
import type { Providers } from "./Providers.ts";

export type FunctionProps = Functions.CreateFunctionRequest;
export type FunctionAttrs = Functions.Function;

export interface FunctionLookup {
  /** Function ID to look up. */
  readonly id?: string;
  /** Function slug to look up. */
  readonly slug?: string;
  /** Project ID containing the function. */
  readonly project_id?: string;
}

export type Function = Resource<
  "Braintrust.Function",
  FunctionProps,
  FunctionAttrs,
  never,
  Providers,
  FunctionLookup
>;

/**
 * A Braintrust function — a reusable LLM prompt, scorer, tool, or code
 * function hosted in a project and invocable via `Functions.Invoke`.
 *
 * Changing `project_id` or `slug` replaces the function.
 *
 * @see https://www.braintrust.dev/docs/api-reference/functions/create-function
 *
 * ### Creating a Function
 * ```typescript
 * const fn = yield* Braintrust.Function("Summarizer", {
 *   project_id: project.id,
 *   name: "Summarizer",
 *   slug: "summarizer",
 *   function_data: { type: "prompt" },
 *   prompt_data: {
 *     prompt: {
 *       type: "chat",
 *       messages: [{ role: "user", content: "Summarize: {{input}}" }],
 *     },
 *     options: { model: "gpt-4o-mini" },
 *   },
 * });
 * ```
 *
 * @resource
 * @product Function
 */
export const Function = Resource<Function>("Braintrust.Function");

export const FunctionProvider = () =>
  Provider.effect(
    Function,
    Effect.gen(function* () {
      const create = yield* Functions.createFunction;
      const get = yield* Functions.getFunctionByFunctionId;
      const update = yield* Functions.updateFunction;
      const del = yield* Functions.deleteFunction;

      return {
        stables: ["id", "project_id", "slug", "created"],
        diff: Effect.fn(function* ({ olds, news }) {
          if (!isResolved(news)) return undefined;
          if (olds.project_id !== news.project_id || olds.slug !== news.slug) {
            return { action: "replace" } as const;
          }
          if (
            olds.function_type !== news.function_type ||
            JSON.stringify(olds.function_schema ?? null) !==
              JSON.stringify(news.function_schema ?? null) ||
            JSON.stringify(olds.origin ?? null) !== JSON.stringify(news.origin ?? null)
          ) {
            return { action: "replace", deleteFirst: true } as const;
          }
        }),
        list: () =>
          Stream.runCollect(Functions.getFunction.items({})).pipe(
            Effect.map((chunk) => Array.from(chunk)),
          ),
        lookup: Effect.fn(function* (query) {
          if (query.id) {
            return yield* get({ function_id: query.id }).pipe(catchNotFound);
          }
          if (query.slug) {
            const items = yield* Stream.runCollect(
              Functions.getFunction.items({
                slug: query.slug,
                project_id: query.project_id,
              }),
            );
            return Array.from(items).find((f) => f.slug === query.slug);
          }
          return undefined;
        }),
        read: Effect.fn(function* ({ olds, output, previous }) {
          if (output?.id) {
            return yield* get({ function_id: output.id }).pipe(catchNotFound);
          }
          if (olds?.slug && olds.project_id) {
            const existing = yield* Functions.getFunction({
              slug: olds.slug,
              project_id: olds.project_id,
              limit: 10,
            }).pipe(
              Effect.map((res) => res.objects.find((f) => f.slug === olds.slug)),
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
            ? yield* get({ function_id: output.id }).pipe(catchNotFound)
            : undefined;

          if (observed === undefined) {
            return yield* create(news);
          }

          return yield* update({
            function_id: observed.id,
            name: news.name,
            description: news.description,
            prompt_data: news.prompt_data,
            function_data: news.function_data,
            tags: news.tags,
          });
        }),
        delete: Effect.fn(function* ({ output }) {
          yield* del({ function_id: output.id }).pipe(ignoreNotFound);
        }),
      };
    }),
  );
