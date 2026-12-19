import * as AI from "@alchemy.run/ai";
import { HarnessLive, nativeModel } from "@alchemy.run/nanocode";
import { SqliteStorage } from "@alchemy.run/nanocode/Bun";
import { describe, expect, test } from "@alchemy.run/test";
import { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { localArt } from "./fixtures/LocalArt.ts";
import { artClient, Viewer, ViewerLive, Vision } from "./fixtures/Vision.ts";

class Direct extends AI.Model<Direct>()("native-live") {}
class Agent extends (AI.Process<Agent>()("NativeLive", {
  description: "Exercise native model dispatch.",
})`Answer briefly.`) {}

describe("Native providers", { tags: ["provider:nanocode", "live"] }, () => {
  const key = process.env.OPENAI_API_KEY;
  test.effect.skipIf(!key)(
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
            nativeModel(Vision, {
              provider: "codex",
              model: process.env.OPENAI_MODEL ?? "gpt-5.4-mini",
              egress: { type: "direct", apiKey: Redacted.make(key!) },
              code_mode: false,
              codex_orchestration: "direct",
              web_search: false,
              subagents: false,
            }),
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
  for (const [provider, key, model, options, route] of [
    [
      "claude",
      process.env.ANTHROPIC_API_KEY,
      process.env.ANTHROPIC_MODEL ?? "claude-sonnet-5-5",
      { max_tokens: 256 },
    ],
    ["claude", process.env.OPENAI_API_KEY, process.env.OPENAI_MODEL ?? "gpt-5.4-mini"],
    ["pi", process.env.ANTHROPIC_API_KEY, process.env.ANTHROPIC_MODEL ?? "claude-sonnet-5-5"],
    ["codex", process.env.OPENAI_API_KEY, process.env.OPENAI_MODEL ?? "gpt-5.4-mini"],
    [
      "antigravity",
      process.env.GEMINI_API_KEY,
      process.env.GEMINI_MODEL ?? "gemini-3.1-flash-lite",
    ],
    [
      "claude",
      process.env.AWS_BEARER_TOKEN_BEDROCK,
      process.env.BEDROCK_MODEL ?? "us.anthropic.claude-sonnet-5-5",
      { max_tokens: 256 },
      { type: "bedrock", region: process.env.BEDROCK_REGION ?? "us-east-1" },
    ],
    [
      "codex",
      process.env.AZURE_OPENAI_API_KEY,
      process.env.AZURE_OPENAI_MODEL ?? "gpt-5.4-mini",
      {},
      {
        type: "azure",
        account: { customSubDomainName: process.env.AZURE_OPENAI_ACCOUNT },
        deployment: { deploymentName: process.env.AZURE_OPENAI_DEPLOYMENT ?? "" },
      },
    ],
  ] as const) {
    test.effect.skipIf(!key)(
      `${provider} responds through AI.Process with ${model}${route ? " on " + route.type : ""}`,
      () => {
        let status: number | undefined;
        let insufficientCredit = false;
        const live = nativeModel(Direct, {
          provider,
          model,
          ...options,
          egress: { ...(route ?? { type: "direct" }), apiKey: Redacted.make(key!) },
          fetch: async (request) => {
            const response = await fetch(request);
            status = response.status;
            if (response.status === 400)
              insufficientCredit = /credit balance|insufficient credit/i.test(
                await response.clone().text(),
              );
            return response;
          },
        });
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
