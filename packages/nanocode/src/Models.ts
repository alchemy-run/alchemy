import type { Contracts } from "nanocode-ts";
import { models } from "nanocode-ts/models";

// The SDK types every id as string. Preserve completion for the pinned release.
interface ModelIds {
  claude:
    | "claude-opus-5-6"
    | "claude-sonnet-5-6"
    | "claude-opus-5-5"
    | "claude-sonnet-5-5"
    | "claude-haiku-5-5"
    | "claude-fable-5-5"
    | "claude-fable-5-2"
    | "claude-mythos-5-2"
    | "claude-fable-5-1"
    | "claude-mythos-5-1"
    | "claude-opus-4-6"
    | "claude-sonnet-4-6"
    | "claude-haiku-4-5";
  codex:
    | "gpt-6.3-astra"
    | "gpt-6.2-astra"
    | "gpt-6.2-sol"
    | "gpt-6-astra"
    | "gpt-6.1-sol"
    | "gpt-6.1-terra"
    | "gpt-6-luna"
    | "glm-5.3"
    | "kimi-k3"
    | "mimo-v2.6-pro";
  antigravity: "gemini-4-neon";
}

type Catalog = {
  readonly [P in keyof ModelIds]: {
    readonly [K in ModelIds[P]]: {
      readonly provider: P;
      readonly model: K;
      readonly contextWindow: number;
    };
  };
};

/** Model ids and context sizes from the Nanocode SDK catalog. */
export const Models = Object.fromEntries(
  models.harnesses.map(({ id: provider, models }) => [
    provider,
    Object.fromEntries(
      models.map(({ id: model, context_window_tokens: contextWindow }) => [
        model,
        { provider, model, contextWindow },
      ]),
    ),
  ]),
) as Catalog;

export function contextWindow(provider: Contracts.ModelProvider, model: string) {
  return models.harnesses.find((h) => h.id === provider)?.models.find((m) => m.id === model)
    ?.context_window_tokens;
}

/** One model from the pinned SDK catalog, including its matching backend and context window. */
export type CatalogModel = { [P in keyof Catalog]: Catalog[P][keyof Catalog[P]] }[keyof Catalog];
