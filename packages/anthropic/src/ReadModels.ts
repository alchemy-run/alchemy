import type * as models from "@distilled.cloud/anthropic/models";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type * as Stream from "effect/Stream";

/** A Claude model as the API reports it: its id, limits and lifecycle. */
export type Model = models.ModelInfo;

/** Which models to list. */
export interface ListModelsOptions {
  /**
   * The lifecycle stages to include.
   * @default every stage
   */
  lifecycle?: Array<"active" | "deprecated" | "retired">;
}

/** Read the models the workspace can call. */
export interface ModelsClient {
  /** The model with this id or alias (`claude-sonnet-4-5`), or `undefined`. */
  get(modelId: string): Effect.Effect<Model | undefined, models.GetModelError, RuntimeContext>;
  /** The available models, newest first, read page by page as the stream is pulled. */
  list(options?: ListModelsOptions): Stream.Stream<Model, models.ListModelsError, RuntimeContext>;
}

/**
 * Read the Claude models your workspace can call: resolve an alias to the
 * model it points at, read a model's context window, or show a picker of
 * what is available.
 *
 * The host calls the API with the deploying stack's API key, bound into it
 * as a secret: Claude API keys have no scopes and cannot be created through
 * the API, so there is no narrower credential to give it.
 *
 * ### Reading models
 * **Example:** Resolve an alias and read its limits
 * ```typescript
 * export default class Api extends Cloudflare.Worker<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const models = yield* Anthropic.ReadModels();
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const model = yield* models.get("claude-haiku-4-5");
 *         const contextWindow = model?.max_input_tokens;
 *         return yield* HttpServerResponse.json({ contextWindow });
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Anthropic.ReadModelsHttp)),
 * ) {}
 * ```
 *
 * **Example:** List the models that are still active
 * ```typescript
 * const active = yield* models.list({ lifecycle: ["active"] }).pipe(Stream.runCollect);
 * ```
 *
 * @binding
 * @product Models
 */
export interface ReadModels extends Binding.Service<
  ReadModels,
  "Anthropic.ReadModels",
  () => Effect.Effect<ModelsClient>
> {}

export const ReadModels = Binding.Service<ReadModels>("Anthropic.ReadModels");
