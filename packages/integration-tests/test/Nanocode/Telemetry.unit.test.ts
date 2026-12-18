import * as AI from "@alchemy.run/ai";
import { harness } from "@alchemy.run/nanocode";
import { SqliteStorage } from "@alchemy.run/nanocode/Bun";
import * as Telemetry from "@alchemy.run/nanocode/Telemetry";
import { describe, expect, test } from "@alchemy.run/test";
import { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Metric from "effect/Metric";
import * as Tracer from "effect/Tracer";
import { Canned, cannedLive, Notes } from "./fixtures/Notes.ts";

describe("Nanocode telemetry", { tags: ["provider:nanocode", "unit"] }, () => {
  test.effect("a replay does not bill twice or drive the runtime a second time", () => {
    const spans: Tracer.Span[] = [];
    const live = Layer.mergeAll(
      harness({
        telemetry: true,
        onMetric: () => {
          throw new Error("offline");
        },
      }),
      AI.DefaultModel(Canned),
      RuntimeContext.phantom,
    ).pipe(Layer.provideMerge(Layer.mergeAll(cannedLive(Effect.void), SqliteStorage(":memory:"))));
    return Effect.gen(function* () {
      const session = (yield* Notes).get("private");
      const before = yield* Metric.value(Telemetry.outputTokens);
      const send = session.prompt("private text", { requestId: "once" });
      yield* send;
      yield* send;
      expect((yield* Metric.value(Telemetry.outputTokens)).count - before.count).toBe(1);
      expect(spans).toHaveLength(1);
      expect(spans[0]!.status._tag).toBe("Ended");
      expect(JSON.stringify([...spans[0]!.attributes])).not.toContain("private");
    }).pipe(
      Effect.provide(live),
      Effect.withTracer(
        Tracer.make({
          span(options) {
            const span = Tracer.nativeTracer.span(options);
            if (options.name === "nanocode.drive") spans.push(span);
            return span;
          },
        }),
      ),
    );
  });

  test.effect(
    "Split completion usage goes to the same counters without inventing model calls",
    () =>
      Effect.gen(function* () {
        const before = yield* Metric.value(Telemetry.inputTokens);
        const calls = yield* Metric.value(Telemetry.modelCalls);
        yield* Telemetry.record({
          type: "turn",
          status: "completed",
          usage: { inputTokens: 17, outputTokens: 4, cachedTokens: 3 },
        });
        expect((yield* Metric.value(Telemetry.inputTokens)).count - before.count).toBe(17);
        expect(yield* Metric.value(Telemetry.modelCalls)).toEqual(calls);
      }),
  );
});
