import { sessionUpgrade } from "@alchemy.run/ai/Process";
import type { HistoryOptions } from "@alchemy.run/ai/Session";
import { describe, expect, test } from "@alchemy.run/test";
import { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";

describe("Session socket replay", { tags: ["unit"] }, () => {
  test.effect("a tail longer than the harness's page starts at the item it asked for", () => {
    const stored = 1200;
    const history = (options?: HistoryOptions) =>
      Effect.sync(() => {
        const newest = options?.after === undefined ? stored : options.after - 1;
        const count = Math.min(options?.take ?? 500, 500, newest);
        return {
          items: Array.from({ length: count }, (_, i) => ({
            seq: newest - i,
            item: { type: "user" as const, text: String(newest - i) },
          })),
          next: count < newest ? newest - count + 1 : undefined,
        };
      });
    const cursor = (query: string) =>
      sessionUpgrade(
        HttpServerRequest.fromWeb(
          new Request("http://session/" + query, { headers: { upgrade: "websocket" } }),
        ),
        undefined,
        history,
      );
    return Effect.gen(function* () {
      expect(yield* cursor("?tail=2")).toBe(1198);
      expect(yield* cursor("?tail=500")).toBe(700);
      expect(yield* cursor("?tail=700")).toBe(500);
      expect(yield* cursor("?tail=1200")).toBe(0);
      expect(yield* cursor("?tail=5000")).toBe(0);
      expect(yield* cursor("?tail=700&after=9")).toBe(9);
    }).pipe(Effect.provide(RuntimeContext.phantom));
  });
});
