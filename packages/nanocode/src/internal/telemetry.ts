import type { LiveTool } from "@alchemy.run/ai/Session";
import type { Contracts } from "nanocode-ts";
import type { HarnessOptions } from "../Harness.ts";

interface Usage {
  readonly estimatedCost?: number;
  readonly inputTokens: number;
  readonly cachedTokens: number;
  readonly outputTokens: number;
}

export type SessionMetric = {
  readonly sessionId: string;
  readonly requestId: string;
  readonly model: string;
} & Metric;

export type Metric =
  | ({
      readonly type: "model";
      readonly call: number;
      readonly replayed: boolean;
      readonly durationMs?: number;
      readonly firstOutputMs?: number;
    } & Usage)
  | {
      readonly type: "tool";
      readonly name: string;
      readonly callId: string;
      readonly durationMs: number;
      readonly failed: boolean;
    }
  | {
      readonly type: "retry";
      readonly attempt: number;
      readonly reason: "busy" | "retry" | "waiting" | "resumed" | "idle";
    }
  | {
      readonly type: "recovery";
      readonly name: string;
      readonly callId: string;
      readonly outcome: "confirmed" | "unknown" | "failed";
    }
  | {
      readonly type: "turn";
      readonly status: string;
      readonly wasmBytes: number;
      readonly durationMs?: number;
      readonly firstTextMs?: number;
    }
  | { readonly type: "resume" };

type ModelCall = {
  call_index: number;
  duration_ns?: number;
  time_to_first_output_ns?: number | null;
  timing?: { replayed?: boolean };
  usage?: {
    input_tokens?: number;
    input_tokens_details?: { cached_tokens?: number };
    output_tokens?: number;
  };
};

export function modelCall(
  event: Contracts.LoggedEvent,
  price?: NonNullable<HarnessOptions["pricing"]>[string],
) {
  const envelope = event.event as { source?: string; event?: { type: string; payload: ModelCall } };
  if (envelope?.source !== "agent" || envelope.event?.type !== "model.call.completed") return;
  const call = envelope.event.payload;
  const inputTokens = call.usage?.input_tokens ?? 0;
  const cachedTokens = call.usage?.input_tokens_details?.cached_tokens ?? 0;
  const outputTokens = call.usage?.output_tokens ?? 0;
  const replayed = call.timing?.replayed ?? false;
  return {
    type: "model" as const,
    call: call.call_index,
    replayed,
    durationMs: call.duration_ns == null ? undefined : call.duration_ns / 1e6,
    firstOutputMs:
      call.time_to_first_output_ns == null ? undefined : call.time_to_first_output_ns / 1e6,
    inputTokens,
    cachedTokens,
    outputTokens,
    estimatedCost:
      !price || !call.usage
        ? undefined
        : replayed
          ? 0
          : (Math.max(0, inputTokens - cachedTokens) * price.input +
              cachedTokens * (price.cached ?? price.input) +
              outputTokens * price.output) /
            1e6,
  };
}

export function timings(emit: (event: Metric) => void) {
  const starts = new Map<string, number>();
  let started: number | undefined;
  let firstTextMs: number | undefined;
  return {
    start() {
      started ??= performance.now();
    },
    text() {
      if (started !== undefined) firstTextMs ??= performance.now() - started;
    },
    tool({ status, name, callId }: LiveTool, durationMs?: number) {
      if (status === "in_progress") {
        starts.set(callId, performance.now());
        return;
      }
      const start = starts.get(callId);
      starts.delete(callId);
      const elapsed = durationMs ?? (start === undefined ? undefined : performance.now() - start);
      if (elapsed !== undefined)
        emit({
          type: "tool",
          name,
          callId,
          durationMs: elapsed,
          failed: status === "failed",
        });
    },
    finish(status: string, wasmBytes: number) {
      emit({
        type: "turn",
        status,
        wasmBytes,
        firstTextMs,
        durationMs: started === undefined ? undefined : performance.now() - started,
      });
      started = firstTextMs = undefined;
      starts.clear();
    },
  };
}

/** A Split completion has aggregate usage, without per-call timings or WASM size. */
export interface TurnMetric {
  readonly type: "turn";
  readonly status: string;
  readonly usage?: Usage;
}

export function turnMetric(report: Contracts.TurnReport): TurnMetric {
  const ok = report.ok as { usage?: Record<string, unknown> } | undefined;
  const usage = ok?.usage;
  const tokens = (n: unknown) =>
    typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? n : 0;
  return {
    type: "turn",
    status: report.status,
    ...(usage && {
      usage: {
        inputTokens: tokens(usage.input_tokens),
        cachedTokens: tokens(usage.cached_input_tokens),
        outputTokens: tokens(usage.output_tokens),
      },
    }),
  };
}
