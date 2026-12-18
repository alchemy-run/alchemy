import * as AiSecrets from "@distilled.cloud/braintrust/ai_secrets";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import { catchNotFound, ignoreNotFound } from "./internal.ts";
import type { Providers } from "./Providers.ts";

export interface AiSecretProps extends Omit<AiSecrets.CreateAiSecretRequest, "secret"> {
  /** Redact the upstream credential before passing it to the stack. Omit to keep the current value. */
  readonly secret?: Redacted.Redacted<string> | null;
}
export type AiSecretAttrs = AiSecrets.AISecret;

export type AiSecret = Resource<
  "Braintrust.AiSecret",
  AiSecretProps,
  AiSecretAttrs,
  never,
  Providers
>;

/**
 * A Braintrust AI provider secret — stores an upstream LLM provider credential
 * (OpenAI, Anthropic, Google, Azure, etc.) for use with the Braintrust AI Proxy
 * and Playground.
 *
 * Changing `org_name` replaces the AI secret.
 *
 * @see https://www.braintrust.dev/docs/api-reference/ai-secrets/create-ai-secret
 *
 * ### Creating an AiSecret
 * ```typescript
 * const secret = yield* Braintrust.AiSecret("OpenAIKey", {
 *   name: "openai-prod",
 *   type: "openai",
 *   secret: Redacted.make("sk-..."),
 * });
 * ```
 *
 * @resource
 * @product AiSecret
 */
export const AiSecret = Resource<AiSecret>("Braintrust.AiSecret");

export const AiSecretProvider = () =>
  Provider.effect(
    AiSecret,
    Effect.gen(function* () {
      const create = yield* AiSecrets.createAiSecret;
      const get = yield* AiSecrets.getAiSecretByAiSecretId;
      const update = yield* AiSecrets.updateAiSecret;
      const del = yield* AiSecrets.deleteAiSecretByAiSecretId;

      return {
        stables: ["id", "org_id", "created"],
        diff: Effect.fn(function* ({ olds, news }) {
          if (!isResolved(news)) return undefined;
          if (olds.org_name !== news.org_name) {
            return { action: "replace" } as const;
          }
        }),
        list: () =>
          Stream.runCollect(AiSecrets.getAiSecret.items({})).pipe(
            Effect.map((chunk) => Array.from(chunk)),
          ),
        read: Effect.fn(function* ({ olds, output, previous }) {
          if (output?.id) {
            return yield* get({ ai_secret_id: output.id }).pipe(catchNotFound);
          }
          if (olds?.name) {
            const existing = yield* AiSecrets.getAiSecret({
              ai_secret_name: olds.name,
              org_name: olds.org_name ?? undefined,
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
            ? yield* get({ ai_secret_id: output.id }).pipe(catchNotFound)
            : undefined;

          if (observed === undefined) {
            return yield* create(news);
          }

          return yield* update({
            ai_secret_id: observed.id,
            name: news.name,
            type: news.type,
            metadata: news.metadata,
            secret: news.secret,
          });
        }),
        delete: Effect.fn(function* ({ output }) {
          yield* del({ ai_secret_id: output.id }).pipe(ignoreNotFound);
        }),
      };
    }),
  );
