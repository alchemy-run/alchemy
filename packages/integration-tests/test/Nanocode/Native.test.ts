import * as AI from "@alchemy.run/ai";
import { HarnessLive, nativeModel } from "@alchemy.run/nanocode";
import { SqliteStorage } from "@alchemy.run/nanocode/Bun";
import { describe, expect, test } from "@alchemy.run/test";
import { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";

class Direct extends AI.Model<Direct>()("native-live") {}
class Agent extends (AI.Process<Agent>()("NativeLive", {
  description: "Exercise native model dispatch.",
})`Answer briefly.`) {}

describe("Native providers", { tags: ["provider:nanocode", "live"] }, () => {
  for (const [provider, key, model] of [
    ["claude", process.env.ANTHROPIC_API_KEY, process.env.ANTHROPIC_MODEL ?? "claude-haiku-4-5"],
    ["claude", process.env.OPENAI_API_KEY, process.env.OPENAI_MODEL ?? "gpt-5.4-mini"],
    ["pi", process.env.ANTHROPIC_API_KEY, process.env.ANTHROPIC_MODEL ?? "claude-haiku-4-5"],
    ["codex", process.env.OPENAI_API_KEY, process.env.OPENAI_MODEL ?? "gpt-5.4-mini"],
    [
      "antigravity",
      process.env.GEMINI_API_KEY,
      process.env.GEMINI_MODEL ?? "gemini-3.1-flash-lite",
    ],
  ] as const) {
    test.effect.skipIf(!key)(
      `${provider} responds through AI.Process with ${model}`,
      () => {
        let status: number | undefined;
        const live = nativeModel(Direct, {
          provider,
          model,
          apiKey: Redacted.make(key!),
          fetch: async (request) => {
            const response = await fetch(request);
            status = response.status;
            return response;
          },
        });
        return Effect.gen(function* () {
          const response = yield* (yield* Agent).get("live").prompt("Say hello briefly.");
          expect(response.text.trim().length).toBeGreaterThan(0);
        }).pipe(
          Effect.catchCause(() =>
            Effect.die("Native provider request failed, HTTP " + (status ?? "unavailable")),
          ),
          Effect.provide(
            Layer.mergeAll(HarnessLive, AI.DefaultModel(Direct), RuntimeContext.phantom).pipe(
              Layer.provideMerge(Layer.mergeAll(live, SqliteStorage(":memory:"))),
            ),
          ),
        );
      },
      { timeout: 60000 },
    );
  }
});
