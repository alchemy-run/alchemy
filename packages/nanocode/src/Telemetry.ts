import * as Effect from "effect/Effect";
import * as Metric from "effect/Metric";
import type { SessionMetric, TurnMetric } from "./internal/telemetry.ts";

const boundaries = Metric.exponentialBoundaries({ start: 1, factor: 2, count: 20 });
export const turns = Metric.counter("nanocode.turns");
export const retries = Metric.counter("nanocode.retries");
export const resumes = Metric.counter("nanocode.resumes");
export const recoveries = Metric.counter("nanocode.recoveries");
export const inputTokens = Metric.counter("nanocode.model.input_tokens");
export const outputTokens = Metric.counter("nanocode.model.output_tokens");
export const cachedTokens = Metric.counter("nanocode.model.cached_tokens");
export const modelCalls = Metric.counter("nanocode.model.calls");
export const turnDuration = Metric.histogram("nanocode.turn.duration_ms", { boundaries });
export const firstText = Metric.histogram("nanocode.turn.first_text_ms", { boundaries });
export const toolDuration = Metric.histogram("nanocode.tool.duration_ms", { boundaries });
export const modelDuration = Metric.histogram("nanocode.model.duration_ms", { boundaries });

export type { TurnMetric } from "./internal/telemetry.ts";
const recordTokens = (usage: { inputTokens: number; cachedTokens: number; outputTokens: number }) =>
  Effect.gen(function* () {
    yield* Metric.update(inputTokens, usage.inputTokens);
    yield* Metric.update(cachedTokens, usage.cachedTokens);
    yield* Metric.update(outputTokens, usage.outputTokens);
  });

/** Record committed usage without attaching session IDs, prompts or tool arguments. */
export const record = (event: SessionMetric | TurnMetric) =>
  Effect.gen(function* () {
    switch (event.type) {
      case "turn":
        yield* turns.pipe(Metric.withAttributes({ status: event.status }), Metric.update(1));
        if ("usage" in event && event.usage) yield* recordTokens(event.usage);
        if ("durationMs" in event && event.durationMs !== undefined)
          yield* Metric.update(turnDuration, event.durationMs);
        if ("firstTextMs" in event && event.firstTextMs !== undefined)
          yield* Metric.update(firstText, event.firstTextMs);
        break;
      case "model":
        if (event.replayed) return;
        yield* Metric.update(modelCalls, 1);
        yield* recordTokens(event);
        if (event.durationMs !== undefined) yield* Metric.update(modelDuration, event.durationMs);
        break;
      case "tool":
        yield* Metric.update(
          Metric.withAttributes(toolDuration, { failed: String(event.failed) }),
          event.durationMs,
        );
        break;
      case "retry":
        yield* retries.pipe(Metric.withAttributes({ reason: event.reason }), Metric.update(1));
        break;
      case "resume":
        yield* Metric.update(resumes, 1);
        break;
      case "recovery":
        yield* recoveries.pipe(Metric.withAttributes({ outcome: event.outcome }), Metric.update(1));
        break;
    }
  });
