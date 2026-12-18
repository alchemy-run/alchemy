import type { Contracts } from "nanocode-ts";

function catalog<const P extends Contracts.ModelProvider, const T extends Record<string, number>>(
  provider: P,
  windows: T,
) {
  return Object.fromEntries(
    Object.entries(windows).map(([model, contextWindow]) => [
      model,
      { provider, model, contextWindow },
    ]),
  ) as {
    readonly [K in keyof T]: {
      readonly provider: P;
      readonly model: K;
      readonly contextWindow: T[K];
    };
  };
}

/** Model ids and context sizes reported by the pinned Nanocode WASM module. */
export const Models = {
  claude: catalog("claude", {
    "claude-opus-5-5": 1000000,
    "claude-sonnet-5-5": 1000000,
    "claude-haiku-5-5": 1000000,
    "claude-fable-5-5": 1000000,
    "claude-fable-5-2": 1000000,
    "claude-mythos-5-2": 1000000,
    "claude-fable-5-1": 1000000,
    "claude-mythos-5-1": 1000000,
    "claude-opus-4-6": 200000,
    "claude-sonnet-4-6": 200000,
    "claude-haiku-4-5": 200000,
  }),
  codex: catalog("codex", {
    "gpt-6.3-astra": 500000,
    "gpt-6.2-astra": 500000,
    "gpt-6.2-sol": 500000,
    "gpt-6-astra": 500000,
    "gpt-6.1-sol": 500000,
    "gpt-6.1-terra": 500000,
    "gpt-6-luna": 272000,
    "glm-5.3": 272000,
    "kimi-k3": 272000,
    "mimo-v2.6-pro": 272000,
  }),
  antigravity: catalog("antigravity", {
    "gemini-4-neon": 1048576,
  }),
};
export function contextWindow(provider: Contracts.ModelProvider, model: string) {
  const entries: Readonly<Record<string, { contextWindow: number }>> =
    provider === "pi" ? {} : Models[provider];
  return entries[model]?.contextWindow;
}

type Catalog = typeof Models;
/** One model from the pinned SDK catalog, including its matching backend and context window. */
export type CatalogModel = { [P in keyof Catalog]: Catalog[P][keyof Catalog[P]] }[keyof Catalog];
