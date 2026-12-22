import type { RuntimeContext } from "alchemy/RuntimeContext";
import type { LanguageModel } from "effect/ai";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { around, type Checks, type List, needsAs, type Stored } from "./Middleware.ts";

const ModelTypeId = "~alchemy/AI/Model" as const;

/**
 * What a harness needs to know about the LLM behind a model. It is said on
 * the model's Layer, since it is a fact of the LLM, not of the name.
 */
export interface ModelOptions {
  /** Tokens of context the model accepts. @default 128000 */
  readonly contextWindow?: number;
  /** Most tokens one answer may have. @default 8192 */
  readonly maxTokens?: number;
  /** Whether the model accepts images. @default false */
  readonly images?: boolean;
  /**
   * The LLM's id at its provider. A harness whose agent loop runs at the
   * provider (Claude Managed Agents on Bedrock) names the model by it. The
   * provider's own Layer (`AIAWS.Model`) sets it.
   */
  readonly id?: string;
}

/** How hard a conversation asks its model to think. */
export type ThinkingEffort = "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

/**
 * How hard the conversation a model request runs for asks its model to
 * think, or `undefined` when it does not say. A harness whose conversations
 * have a thinking level (`Pi.Harness`) provides it around each request, and a
 * model's `LanguageModel` Layer or its middleware maps it to the provider's
 * own parameters. Levels a provider lacks are its Layer's to round.
 */
export const ThinkingLevel = Context.Reference<ThinkingEffort | undefined>("AI.ThinkingLevel", {
  defaultValue: () => undefined,
});

/**
 * A model a harness can run conversations on, named once and backed by an
 * Effect AI `LanguageModel` Layer. Conversations store the name; which LLM
 * answers is the Layer you provide.
 */
export interface ModelClass<
  Self,
  Name extends string,
  Ms extends List = List,
> extends Context.ServiceClass<Self, `AI.Model/${Name}`, ModelService> {
  readonly [ModelTypeId]: true;
  readonly modelName: Name;
  /** The middleware every round on this model runs through, in list order. */
  readonly middleware: Ms;
  /**
   * Back this model with an Effect AI `LanguageModel` Layer. It is built
   * when an instance first opens its harness, so it may need the runtime
   * context (a Worker's AI binding); everything else it needs is taken
   * from where this Layer is provided, as is a Layer for each middleware
   * the model lists that checks something.
   */
  layer<E, R>(
    languageModel: Layer.Layer<LanguageModel.LanguageModel, E, R>,
    options?: ModelOptions,
  ): Layer.Layer<Self, never, Exclude<R, RuntimeContext> | Checks<Ms>>;
}

/**
 * What a model tag holds: its `LanguageModel` Layer, with the services it
 * needed where it was provided already applied, and what that LLM can take.
 * A harness builds the Layer when an instance opens, where the runtime
 * context exists.
 */
export interface ModelService {
  readonly options: ModelOptions;
  readonly languageModel: Layer.Layer<LanguageModel.LanguageModel, unknown, RuntimeContext>;
  /**
   * Whether a session on this model must be started as someone: a
   * middleware it lists has no Layer, so what the session acts as answers it.
   *
   * @internal
   */
  readonly needsAs: boolean;
  /**
   * Run one round (one call of the `LanguageModel`) through the model's
   * middleware, as a session that acts as `as`. A harness calls it with
   * what the round's session was started as.
   *
   * @internal
   */
  readonly round: (
    as: Stored | undefined,
  ) => <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, unknown, R>;
}

export type AnyModel = ModelClass<any, string, any>;

export const isModel = (u: unknown): u is AnyModel =>
  typeof u === "function" && u !== null && ModelTypeId in u;

/**
 * Declare a model. The same declaration runs on any harness.
 *
 * **Example:** A model backed by Workers AI
 * ```typescript
 * export class Fast extends AI.Model<Fast>()("fast") {}
 *
 * export const FastLive = Layer.unwrap(
 *   Effect.gen(function* () {
 *     const ai = yield* Cloudflare.Workers.AI();
 *     return Fast.layer(ai.model({ model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast" }));
 *   }),
 * ).pipe(Layer.provide(Cloudflare.Workers.AIBinding));
 * ```
 *
 * **Example:** Metering every round against the session's user
 * ```typescript
 * // `Session` provides `Customer`; `SpendCap` requires it and may refuse the round.
 * export class Smart extends AI.Model<Smart>()("smart", { middleware: [Session, SpendCap] }) {}
 *
 * export const SmartLive = Smart.layer(languageModel).pipe(Layer.provide(SpendCapLive));
 * ```
 *
 * **Example:** Saying what the LLM can take
 * ```typescript
 * export class Smart extends AI.Model<Smart>()("smart") {}
 *
 * export const SmartLive = Smart.layer(languageModel, { contextWindow: 200_000, images: true });
 * ```
 */
export const Model =
  <Self>() =>
  <const Name extends string, const Ms extends List = readonly []>(
    name: Name,
    options?: {
      /**
       * Effect RPC middleware every round on this model runs through, in
       * list order: the first entry runs first, and what it provides (a
       * `RequestContext` such as the current user) reaches later entries.
       * An entry with a Layer where the model's Layer is provided runs it;
       * one without is answered by what the round's session was started
       * as. A middleware's failure fails the round.
       */
      readonly middleware?: Ms;
    },
  ): ModelClass<Self, Name, Ms> => {
    const Tag = Context.Service<Self, ModelService>()(`AI.Model/${name}`);
    const middleware = options?.middleware ?? ([] as unknown as Ms);
    return class extends Tag {
      static readonly [ModelTypeId] = true;
      static readonly modelName = name;
      static readonly middleware = middleware;
      static layer<E, R>(
        languageModel: Layer.Layer<LanguageModel.LanguageModel, E, R>,
        options: ModelOptions = {},
      ) {
        return Layer.effect(
          this as never,
          Effect.map(Effect.context<never>(), (context): ModelService => ({
            options,
            needsAs: needsAs(middleware, context),
            round: (as) => around(middleware, context, { name: `AI.Model/${name}`, as }),
            // oxlint-disable-next-line effecttsgo/unsafe-effect-type-assertion -- the captured context holds everything but the runtime context
            languageModel: Layer.provide(
              languageModel,
              Layer.succeedContext(context),
            ) as Layer.Layer<LanguageModel.LanguageModel, unknown, RuntimeContext>,
          })),
        );
      }
    } as unknown as ModelClass<Self, Name, Ms>;
  };
