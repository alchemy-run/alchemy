import * as ai from "@distilled.cloud/cloudflare/ai";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { makeLanguageModelLayer } from "../AI/LanguageModel.ts";
import { makeAccountAuth, type AccountAuth } from "../internal/AccountAuth.ts";
import { ReadSecretBinding } from "../SecretsStore/ReadSecretBinding.ts";
import { AI, WorkersAIError, type AIClient } from "./AI.ts";
import type { AIBinding } from "./AIBinding.ts";

/** Build an {@link AIClient} over the Workers AI REST API. */
const makeHttpAIClient = ({ authorize, accountId }: AccountAuth): AIClient => {
  const toError = (cause: unknown) =>
    new WorkersAIError({
      message:
        typeof cause === "object" && cause !== null && "message" in cause
          ? String(cause.message)
          : "Workers AI request failed",
      cause,
    });
  const self: AIClient = {
    raw: Effect.die(
      new WorkersAIError({
        message:
          "Workers.AIHttp has no native `Ai` handle; use `run`, `models` or `model` instead.",
        cause: new Error("unsupported"),
      }),
    ),
    run: (model, inputs) =>
      authorize(
        Effect.gen(function* () {
          return yield* ai.runAi({
            accountId: yield* accountId,
            modelName: model,
            ...(inputs as object),
          });
        }),
      ).pipe(Effect.mapError(toError)) as ReturnType<AIClient["run"]>,
    models: (params) =>
      authorize(
        Effect.gen(function* () {
          const listed = yield* ai.listModels({
            accountId: yield* accountId,
            ...(params as object),
          });
          return listed.result as never;
        }),
      ).pipe(Effect.mapError(toError)),
    model: (options) => makeLanguageModelLayer({ ...options, client: self }),
  };
  return self;
};

/**
 * Implementation of {@link AI} over the Workers AI REST API, usable from any
 * host. The host gets one account API token granted `Workers AI Read`, the
 * permission group that runs models, unless the binding passes `token`, a
 * Secrets Store secret holding one.
 *
 * `run`, `models` and `model` work as over the native binding; `raw` has no
 * REST equivalent and dies. Inside a Worker, prefer `AIBinding`, which needs
 * no token.
 *
 * @layer
 * @provides Cloudflare.Workers.AI
 * @product Workers AI
 * @category AI
 */
export const AIHttp = Layer.effect(
  AI,
  Effect.gen(function* () {
    const auth = yield* makeAccountAuth("WorkersAI", "Workers AI Read");
    return Effect.fn(function* (_binding: AIBinding) {
      return makeHttpAIClient(yield* auth());
    });
  }),
).pipe(Layer.provide(ReadSecretBinding));
