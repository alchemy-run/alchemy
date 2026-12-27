/**
 * What a round needs to be for Claude, on Anthropic and on Amazon Bedrock
 * alike: its settings, and the schemas of its tools. What settings a model
 * accepts depends on its release, and it refuses a request with one it does not.
 *
 * @internal
 */
import { LanguageModel, Tool } from "effect/ai";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { ReasoningLevel, RoundSettings } from "../RoundSettings.ts";
import { plainNumbers } from "./plainNumbers.ts";

/** What the user set on the model, which the harness never overrides. */
export interface ClaudeOwn {
  readonly maxTokens?: number | undefined;
  /** Whether a temperature, or another way to sample, is set. */
  readonly samples: boolean;
  /** Whether thinking, or an effort, is set. */
  readonly thinks: boolean;
}

export interface ClaudeSettings {
  readonly maxTokens?: number;
  readonly temperature?: number;
  readonly topP?: number;
  readonly thinking?:
    | { readonly type: "adaptive"; readonly display: "summarized" }
    | { readonly type: "enabled"; readonly budget_tokens: number };
  readonly effort?: "low" | "medium" | "high" | "xhigh" | "max";
}

/** A Claude's release as a number: 405 for 4.5. One that says none is a new one. */
const releaseOf = (id: string): number => {
  const [, major, minor] =
    /claude-(?:[a-z]+-)?(\d)(?:-(\d{1,2}))?(?!\d)/.exec(id) ?? /claude-v(\d)/.exec(id) ?? [];
  return major === undefined ? Infinity : Number(major) * 100 + Number(minor ?? 0);
};

/** Tokens to think with, for the releases that take a budget and not an effort. */
const BUDGET = { minimal: 1024, low: 2048, medium: 8192, high: 16_384, xhigh: 16_384, max: 16_384 };
/** The least a budget may be, and the least left for the answer beside it. */
const ROOM = 1024;
/** The most every release that takes a budget can write. */
const MOST = 32_000;

const effortOf = (level: ReasoningLevel, release: number): ClaudeSettings["effort"] => {
  if (level === "none" || level === "minimal") return "low";
  return level === "xhigh" && release < 407 ? "high" : level;
};

export const claudeSettings = (
  id: string,
  { maxTokens, temperature, topP, reasoning }: RoundSettings,
  own: ClaudeOwn,
): ClaudeSettings => {
  const release = releaseOf(id);
  const limit = own.maxTokens === undefined && maxTokens !== undefined ? { maxTokens } : {};
  // From 4.7 Claude takes no temperature.
  const sampling =
    release >= 407 || own.samples || own.thinks
      ? {}
      : temperature !== undefined
        ? { temperature }
        : topP !== undefined
          ? { topP }
          : {};
  if (reasoning === undefined || own.thinks) return { ...limit, ...sampling };

  if (release >= 406) {
    // 4.6 takes a temperature, but not while it thinks.
    if (own.samples) return limit;
    const effort = effortOf(reasoning, release)!;
    return reasoning === "none"
      ? { ...limit, ...sampling, effort }
      : { ...limit, thinking: { type: "adaptive", display: "summarized" }, effort };
  }

  const thinks = release >= 400 || release === 307;
  if (!thinks || reasoning === "none" || own.samples) return { ...limit, ...sampling };
  // The budget counts against the answer's limit, so it is added to what the harness asked for.
  const most = own.maxTokens ?? Math.min((maxTokens ?? 8192) + BUDGET[reasoning], MOST);
  const budget_tokens = Math.min(BUDGET[reasoning], most - ROOM);
  if (budget_tokens < ROOM) return { ...limit, ...sampling };
  return {
    ...(own.maxTokens === undefined ? { maxTokens: most } : {}),
    thinking: { type: "enabled", budget_tokens },
  };
};

/** `tool` with its numbers offered as numbers only, if a harness described it as JSON Schema. */
const withPlainNumbers = (tool: Tool.Any): Tool.Any =>
  Tool.isDynamic(tool) && tool.jsonSchema !== undefined
    ? Object.assign(Object.create(Object.getPrototypeOf(tool)), tool, {
        jsonSchema: plainNumbers(tool.jsonSchema),
      })
    : tool;

/**
 * `model` with the tools a harness offers it described as Claude reads them
 * right: told a number may also be the string `"NaN"`, Claude sends every
 * number as a string, and the tool refuses it.
 */
export const withClaudeTools = <E, R>(
  model: Layer.Layer<LanguageModel.LanguageModel, E, R>,
): Layer.Layer<LanguageModel.LanguageModel, E, R> =>
  Layer.effect(
    LanguageModel.LanguageModel,
    LanguageModel.LanguageModel.pipe(
      Effect.map((service) => {
        // Each method keeps its own overloads: only the toolkit it is given changes.
        const plain = <Method>(method: Method): Method =>
          ((options: { readonly toolkit?: { readonly tools?: Record<string, Tool.Any> } }) => {
            const { toolkit } = options;
            const tools = Effect.isEffect(toolkit) ? undefined : toolkit?.tools;
            return (method as (options: object) => unknown)(
              tools === undefined
                ? options
                : {
                    ...options,
                    toolkit: {
                      ...toolkit,
                      tools: Object.fromEntries(
                        Object.entries(tools).map(([name, tool]) => [name, withPlainNumbers(tool)]),
                      ),
                    },
                  },
            );
          }) as Method;
        return {
          ...service,
          generateText: plain(service.generateText),
          generateObject: plain(service.generateObject),
          streamText: plain(service.streamText),
        };
      }),
    ),
  ).pipe(Layer.provide(model));
