import * as AI from "@alchemy.run/ai";
import { HarnessLive, nativeModel } from "@alchemy.run/nanocode";
import { SqliteStorage } from "@alchemy.run/nanocode/Bun";
import { describe, expect, test } from "@alchemy.run/test";
import { RuntimeContext } from "alchemy/RuntimeContext";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import {
  anthropicModel,
  azureModel,
  azureRoute,
  bedrockModel,
  bedrockRoute,
  direct,
  geminiModel,
  openaiModel,
} from "./fixtures/LiveModels.ts";
import { localArt } from "./fixtures/LocalArt.ts";
import { artClient, Viewer, ViewerLive, Vision } from "./fixtures/Vision.ts";

class Direct extends AI.Model<Direct>()("native-live") {}
class Agent extends (AI.Process<Agent>()("NativeLive", {
  description: "Exercise native model dispatch.",
})`Answer briefly.`) {}

describe("Native providers", { tags: ["provider:nanocode", "live"] }, () => {
  test.effect.skipIf(!process.env.OPENAI_API_KEY)(
    "a native vision model identifies the color returned only in an MCP image",
    () => {
      const calls: string[] = [];
      const live = ViewerLive.pipe(
        Layer.provideMerge(
          Layer.mergeAll(
            HarnessLive,
            AI.DefaultModel(Vision),
            RuntimeContext.phantom,
            artClient(localArt((id) => calls.push(id))),
          ),
        ),
        Layer.provideMerge(
          Layer.mergeAll(
            SqliteStorage(":memory:"),
            Layer.unwrap(
              Effect.map(
                Config.all({ model: openaiModel, egress: direct("OPENAI_API_KEY") }),
                (settings) =>
                  nativeModel(Vision, {
                    provider: "codex",
                    ...settings,
                    code_mode: false,
                    codex_orchestration: "direct",
                    web_search: false,
                    subagents: false,
                  }),
              ),
            ),
          ),
        ),
      );
      return Effect.gen(function* () {
        const answer = yield* (yield* Viewer)
          .get("picture")
          .prompt(
            "Call art_draw once, inspect the image and reply with just the color name in English.",
          );
        expect(calls).toHaveLength(1);
        expect(answer.text.trim()).toMatch(/\bred[.!]?$/i);
      }).pipe(Effect.provide(live));
    },
    { timeout: 60000 },
  );
  for (const { name, provider, gate, model, max_tokens, egress } of [
    {
      name: "claude on Anthropic",
      provider: "claude",
      gate: process.env.ANTHROPIC_API_KEY,
      model: anthropicModel,
      max_tokens: 256,
      egress: direct("ANTHROPIC_API_KEY"),
    },
    {
      name: "claude on OpenAI",
      provider: "claude",
      gate: process.env.OPENAI_API_KEY,
      model: openaiModel,
      egress: direct("OPENAI_API_KEY"),
    },
    {
      name: "pi on Anthropic",
      provider: "pi",
      gate: process.env.ANTHROPIC_API_KEY,
      model: anthropicModel,
      egress: direct("ANTHROPIC_API_KEY"),
    },
    {
      name: "codex on OpenAI",
      provider: "codex",
      gate: process.env.OPENAI_API_KEY,
      model: openaiModel,
      egress: direct("OPENAI_API_KEY"),
    },
    {
      name: "antigravity on Google",
      provider: "antigravity",
      gate: process.env.GEMINI_API_KEY,
      model: geminiModel,
      egress: direct("GEMINI_API_KEY"),
    },
    {
      name: "claude on Bedrock",
      provider: "claude",
      gate: process.env.AWS_BEARER_TOKEN_BEDROCK,
      model: bedrockModel,
      max_tokens: 256,
      egress: bedrockRoute,
    },
    {
      name: "codex on Azure",
      provider: "codex",
      gate: process.env.AZURE_OPENAI_API_KEY,
      model: azureModel,
      egress: azureRoute,
    },
  ] as const) {
    test.effect.skipIf(!gate)(
      `${name} responds through AI.Process`,
      () => {
        let status: number | undefined;
        let insufficientCredit = false;
        const live = Layer.unwrap(
          Effect.map(Config.all({ model, egress }), (settings) =>
            nativeModel(Direct, {
              provider,
              max_tokens,
              ...settings,
              fetch: async (request: Request) => {
                const response = await fetch(request);
                status = response.status;
                if (response.status === 400)
                  insufficientCredit = /credit balance|insufficient credit/i.test(
                    await response.clone().text(),
                  );
                return response;
              },
            }),
          ),
        );
        return Effect.gen(function* () {
          const response = yield* (yield* Agent).get("live").prompt("Say hello briefly.");
          expect(response.text.trim().length).toBeGreaterThan(0);
        }).pipe(
          Effect.catchCause(() =>
            Effect.die(
              "Native provider request failed, HTTP " +
                (status ?? "unavailable") +
                (insufficientCredit ? " (insufficient credit)" : ""),
            ),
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
