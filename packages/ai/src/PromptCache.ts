/**
 * How a harness's prompt-cache breakpoints cross Effect AI. A harness decides
 * what to cache and for how long; Effect AI has no setting of its own for it,
 * so a breakpoint travels in the prompt's provider options.
 *
 * @module
 */
import { LanguageModel, Prompt } from "effect/ai";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Predicate from "effect/Predicate";
import type * as Schema from "effect/Schema";

/** How long a provider keeps what was cached. */
export type PromptCacheTtl = "5m" | "1h";

/**
 * Provider options that end a cached prefix at the message or part they are
 * put on. Written under each provider that takes explicit breakpoints
 * (Anthropic, and Claude on Amazon Bedrock); a provider reads only its own
 * name, so on any other model they say nothing.
 */
export const cacheBreakpoint = (ttl?: PromptCacheTtl): Prompt.ProviderOptions => {
  const lifetime: Record<string, string> = ttl === undefined ? {} : { ttl };
  return {
    anthropic: { cacheControl: { type: "ephemeral", ...lifetime } },
    bedrock: { cachePoint: { type: "default", ...lifetime } },
  };
};

type CacheControl = { readonly type: "ephemeral"; readonly ttl?: PromptCacheTtl | undefined };

/** `options` with the breakpoint it has, if it has one, as `control` says. */
const governed = <Options extends Prompt.ProviderOptions>(
  options: Options,
  control: CacheControl | null,
): Options => {
  const { anthropic } = options as Prompt.ProviderOptions;
  if (!Predicate.isObject(anthropic) || !("cacheControl" in anthropic)) return options;
  const { cacheControl: _, ...rest } = anthropic as Schema.JsonObject;
  const { cacheControl } = cacheBreakpoint(control?.ttl).anthropic as Schema.JsonObject;
  return {
    ...options,
    anthropic: control === null ? rest : { ...rest, cacheControl: cacheControl! },
  };
};

/**
 * `model` with every Anthropic breakpoint its prompts carry living as long as
 * `control` says, or none at all when it is `null`. What a user sets on the
 * model wins over the harness, and Anthropic refuses a request where the two
 * differ.
 */
export const governCache = <E, R>(
  model: Layer.Layer<LanguageModel.LanguageModel, E, R>,
  control: CacheControl | null,
): Layer.Layer<LanguageModel.LanguageModel, E, R> => {
  /** A message or a part, which are plain objects, with its options governed. */
  const withOptions = <Each extends { readonly options: Prompt.ProviderOptions }>(
    each: Each,
  ): Each => Object.assign({}, each, { options: governed(each.options, control) });
  const promptOf = (input: Prompt.RawInput): Prompt.Prompt =>
    Prompt.fromMessages(
      Prompt.make(input).content.map((message) =>
        typeof message.content === "string"
          ? withOptions(message)
          : Object.assign(withOptions(message), {
              content: message.content.map((part) => withOptions(part)),
            }),
      ) as ReadonlyArray<Prompt.Message>,
    );
  return Layer.effect(
    LanguageModel.LanguageModel,
    LanguageModel.LanguageModel.pipe(
      Effect.map((service) => {
        // Each method keeps its own overloads: only the prompt it is given changes.
        const governing = <Method>(method: Method): Method =>
          ((options: { readonly prompt: Prompt.RawInput }) =>
            (method as (options: object) => unknown)({
              ...options,
              prompt: promptOf(options.prompt),
            })) as Method;
        return {
          ...service,
          generateText: governing(service.generateText),
          generateObject: governing(service.generateObject),
          streamText: governing(service.streamText),
        };
      }),
    ),
  ).pipe(Layer.provide(model));
};
