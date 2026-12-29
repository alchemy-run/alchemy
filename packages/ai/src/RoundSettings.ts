/**
 * How the settings a harness makes a round with cross Effect AI. Effect AI's
 * calls take a prompt, tools and a tool choice, and nothing else: how long an
 * answer may be, how hard to think and how to sample are each provider's own.
 * So a harness says them here, and the model's Layer says them its provider's way.
 *
 * @module
 */
import { LanguageModel } from "effect/ai";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import type { ModelOptions } from "./Model.ts";

/** How hard a model thinks before it answers. `none` is as little as it can. */
export type ReasoningLevel = "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

const LEVELS: ReadonlySet<string> = new Set<ReasoningLevel>([
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
]);

export const isReasoningLevel = (level: unknown): level is ReasoningLevel =>
  typeof level === "string" && LEVELS.has(level);

/** What a harness asks of one round. What it does not say is the model's own default. */
export interface RoundSettings {
  /** Most tokens the answer may have. */
  readonly maxTokens?: number | undefined;
  readonly temperature?: number | undefined;
  readonly topP?: number | undefined;
  readonly reasoning?: ReasoningLevel | undefined;
}

/**
 * The settings of the round being run. The Layers that back a model with a
 * provider's (`AIAnthropic.Model`, `AIOpenAI.Model`, `AIAWS.Model`,
 * `AICloudflare.Model`, each cloud's `AnthropicModel` and `OpenAIModel`) read it; a `LanguageModel` of
 * your own may too.
 */
export const CurrentRoundSettings = Context.Reference<RoundSettings>("alchemy/AI/RoundSettings", {
  defaultValue: () => ({}),
});

/** The `maxTokens` a harness is told when its model's Layer does not say. */
export const DEFAULT_MAX_TOKENS = 8192;

/**
 * The limit to send for a round whose harness asked for `asked`. A harness
 * has to be told some limit, so when nobody set one, being asked for that
 * placeholder is not being asked for anything: a smaller one is.
 */
export const maxTokensOf = (
  asked: number | undefined,
  { maxTokens }: Pick<ModelOptions, "maxTokens">,
): number | undefined => {
  if (maxTokens !== undefined) return Math.min(asked ?? maxTokens, maxTokens);
  return asked !== undefined && asked < DEFAULT_MAX_TOKENS ? asked : undefined;
};

type Call = Effect.Effect<any, any, any> | Stream.Stream<any, any, any>;

/** Run a call with a provider's per-call `config`, or as it is when that says nothing. */
export const providing =
  <I, Config extends object>(service: Context.Key<I, Config>, config: Config) =>
  <C extends Call>(call: C): C =>
    (Object.keys(config).length === 0
      ? call
      : Effect.isEffect(call)
        ? Effect.provideService(call, service, config)
        : Stream.provideService(call as Stream.Stream<any, any, any>, service, config)) as C;

/** `model` with every call it is given run as `run` says, for the settings of its round. */
export const withRoundSettings = <E, R>(
  model: Layer.Layer<LanguageModel.LanguageModel, E, R>,
  run: (settings: RoundSettings) => <C extends Call>(call: C) => C,
): Layer.Layer<LanguageModel.LanguageModel, E, R> =>
  Layer.effect(
    LanguageModel.LanguageModel,
    LanguageModel.LanguageModel.pipe(
      Effect.map((service) => {
        type Method = (options: never) => Effect.Effect<unknown, unknown, unknown>;
        // Each method keeps its own overloads: only the context it runs in changes.
        const effect = <M>(method: M): M =>
          ((options: never) =>
            CurrentRoundSettings.pipe(
              Effect.flatMap((settings) => run(settings)((method as Method)(options))),
            )) as M;
        const stream = <M>(method: M): M =>
          ((options: never) =>
            CurrentRoundSettings.pipe(
              Effect.map((settings) =>
                run(settings)(
                  (method as (options: never) => Stream.Stream<unknown, unknown, unknown>)(options),
                ),
              ),
              Stream.unwrap,
            )) as M;
        return {
          ...service,
          generateText: effect(service.generateText),
          generateObject: effect(service.generateObject),
          streamText: stream(service.streamText),
        };
      }),
    ),
  ).pipe(Layer.provide(model));
