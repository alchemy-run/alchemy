import * as AiSecrets from "@distilled.cloud/braintrust/ai_secrets";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { catchNotFound, ignoreNotFound } from "./internal.ts";
import type { Providers } from "./Providers.ts";

export type AiSecretProps = AiSecrets.CreateAiSecretRequest;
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
        read: Effect.fn(function* ({ output }) {
          if (!output?.id) return undefined;
          return yield* get({ ai_secret_id: output.id }).pipe(catchNotFound);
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
