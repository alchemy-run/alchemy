import * as AI from "@alchemy.run/ai";
import { LanguageModel, Response } from "effect/ai";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

export class Canned extends AI.Model<Canned>()("canned") {}

const once = Response.Usage.make({
  inputTokens: { total: 1, uncached: 1, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
});

export const cannedLive = (wait: Effect.Effect<void>, usage = once) =>
  Canned.layer(
    Layer.effect(
      LanguageModel.LanguageModel,
      LanguageModel.make({
        generateText: () =>
          Effect.succeed([
            { type: "text", text: "Noted." },
            { type: "finish", reason: "stop", usage },
          ]),
        streamText: (options) =>
          Stream.unwrap(
            Effect.as(
              wait,
              Stream.make<Array<Response.StreamPartEncoded>>(
                { type: "text-start", id: "answer" },
                {
                  type: "text-delta",
                  id: "answer",
                  delta:
                    JSON.stringify(options.prompt)
                      .match(/\b(first-marker|second-marker)\b/g)
                      ?.at(-1) ?? "Noted.",
                },
                { type: "text-end", id: "answer" },
                { type: "finish", reason: "stop", usage },
              ),
            ),
          ),
      }),
    ),
  );

export class Notes extends (AI.Process<Notes>()("Notes", {
  description: "Keep what you are told.",
})`
  Reply with the single word Noted.
`) {}
