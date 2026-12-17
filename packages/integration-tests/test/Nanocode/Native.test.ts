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
    ["claude", process.env.ANTHROPIC_API_KEY, process.env.ANTHROPIC_MODEL ?? "claude-3-5-haiku-latest"],
    ["pi", process.env.ANTHROPIC_API_KEY, process.env.ANTHROPIC_MODEL ?? "claude-3-5-haiku-latest"],
    ["codex", process.env.OPENAI_API_KEY, process.env.OPENAI_MODEL ?? "gpt-4.1-mini"],
    ["antigravity", process.env.GEMINI_API_KEY, process.env.GEMINI_MODEL ?? "gemini-2.5-flash"],
  ] as const) {
    test.effect.skipIf(!key)(
      `${provider} responds through AI.Process`,
      () => {
        const live = nativeModel(Direct, { provider, model, apiKey: Redacted.make(key!) });
        return Effect.gen(function* () {
          const response = yield* (yield* Agent).get("live").prompt("Say hello briefly.");
          expect(response.text.trim().length).toBeGreaterThan(0);
        }).pipe(
          Effect.catchCause(() => Effect.die("Native provider request failed")),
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
