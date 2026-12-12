import * as Prompts from "@distilled.cloud/braintrust/prompts";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { catchNotFound, ignoreNotFound } from "./internal.ts";
import type { Providers } from "./Providers.ts";

export type PromptProps = Prompts.CreatePromptRequest;
export type PromptAttrs = Prompts.Prompt;

export interface PromptLookup {
  /** Prompt ID to look up. */
  readonly id?: string;
  /** Prompt slug to look up. */
  readonly slug?: string;
  /** Project ID containing the prompt. */
  readonly project_id?: string;
}

export type Prompt = Resource<
  "Braintrust.Prompt",
  PromptProps,
  PromptAttrs,
  never,
  Providers,
  PromptLookup
>;

/**
 * A Braintrust prompt — a versioned LLM prompt template with model options,
 * tools, and optional parser configuration.
 *
 * Changing `project_id` replaces the prompt.
 *
 * @see https://www.braintrust.dev/docs/api-reference/prompts/create-prompt
 *
 * ### Creating a Prompt
 * ```typescript
 * const prompt = yield* Braintrust.Prompt("ClassifierPrompt", {
 *   project_id: project.id,
 *   name: "Support Classifier",
 *   slug: "support-classifier",
 *   description: "Classifies inbound customer support tickets",
 *   prompt_data: {
 *     prompt: {
 *       type: "chat",
 *       messages: [
 *         { role: "system", content: "Classify the user's ticket." },
 *         { role: "user", content: "{{input}}" },
 *       ],
 *     },
 *     options: { model: "gpt-4o-mini" },
 *   },
 * });
 * ```
 *
 * @resource
 * @product Prompt
 */
export const Prompt = Resource<Prompt>("Braintrust.Prompt");

export const PromptProvider = () =>
  Provider.effect(
    Prompt,
    Effect.gen(function* () {
      const create = yield* Prompts.createPrompt;
      const get = yield* Prompts.getPromptByPromptId;
      const update = yield* Prompts.updatePrompt;
      const del = yield* Prompts.deletePrompt;

      return {
        stables: ["id", "project_id", "created"],
        diff: Effect.fn(function* ({ olds, news }) {
          if (!isResolved(news)) return undefined;
          if (olds.project_id !== news.project_id) {
            return { action: "replace" } as const;
          }
          if (
            olds.function_type !== news.function_type ||
            JSON.stringify(olds.environment_slugs ?? null) !==
              JSON.stringify(news.environment_slugs ?? null)
          ) {
            return {
              action: "replace",
              deleteFirst: olds.slug === news.slug,
            } as const;
          }
        }),
        list: () =>
          Stream.runCollect(Prompts.getPrompt.items({})).pipe(
            Effect.map((chunk) => Array.from(chunk)),
          ),
        lookup: Effect.fn(function* (query) {
          if (query.id) {
            return yield* get({ prompt_id: query.id }).pipe(catchNotFound);
          }
          if (query.slug) {
            const items = yield* Stream.runCollect(
              Prompts.getPrompt.items({
                slug: query.slug,
                project_id: query.project_id,
              }),
            );
            return Array.from(items).find((p) => p.slug === query.slug);
          }
          return undefined;
        }),
        read: Effect.fn(function* ({ olds, output, previous }) {
          if (output?.id) {
            return yield* get({ prompt_id: output.id }).pipe(catchNotFound);
          }
          if (olds?.slug && olds.project_id) {
            const existing = yield* Prompts.getPrompt({
              slug: olds.slug,
              project_id: olds.project_id,
              limit: 10,
            }).pipe(
              Effect.map((res) => res.objects.find((p) => p.slug === olds.slug)),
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
            ? yield* get({ prompt_id: output.id }).pipe(catchNotFound)
            : undefined;

          if (observed === undefined) {
            return yield* create(news);
          }

          return yield* update({
            prompt_id: observed.id,
            name: news.name,
            slug: news.slug,
            description: news.description,
            prompt_data: news.prompt_data,
            tags: news.tags,
          });
        }),
        delete: Effect.fn(function* ({ output }) {
          yield* del({ prompt_id: output.id }).pipe(ignoreNotFound);
        }),
      };
    }),
  );
