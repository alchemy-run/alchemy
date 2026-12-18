import * as Logs from "@distilled.cloud/braintrust/logs";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { TraceData } from "effect/observability/OtlpTracer";
import { bindBraintrust } from "../BraintrustBindings.ts";
import type { FeedbackProjectLogsRequest } from "../Logs/Feedback.ts";
import type { InsertProjectLogsRequest } from "../Logs/Insert.ts";
import type { ProjectReference } from "../Project.ts";
import { feedbackTransport, writeTransport } from "../Transport.ts";

/**
 * Braintrust's answer to an OTLP export.
 *
 * - `Accepted`: every span was stored. `warning` carries a message the server
 *   attached to a full acceptance.
 * - `Partial`: the server rejected `rejectedSpans` of the batch. OTLP does not
 *   say which, so treat the whole batch as unconfirmed.
 */
export type ExportAcknowledgement =
  | { readonly _tag: "Accepted"; readonly warning?: string }
  | { readonly _tag: "Partial"; readonly rejectedSpans: number; readonly errorMessage?: string };

/** The trace writes of one project. */
export interface TraceWriter {
  /**
   * Export OTLP spans, with their own trace and span IDs and timestamps, to
   * the project's logs. `data` is what Effect's OTLP exporter batches.
   */
  readonly export: (
    data: TraceData,
  ) => Effect.Effect<
    ExportAcknowledgement,
    Logs.ExportOtelTracesError | Cause.TimeoutError,
    RuntimeContext
  >;
  /** Insert log events into the project. */
  readonly insert: (
    request: InsertProjectLogsRequest,
  ) => Effect.Effect<
    Logs.InsertEventsResponse,
    Logs.CreateProjectLogInsertError | Cause.TimeoutError,
    RuntimeContext
  >;
  /** Attach feedback to logged events. Sent once: never retried, never redirected. */
  readonly feedback: (
    request: FeedbackProjectLogsRequest,
  ) => Effect.Effect<
    Logs.FeedbackResponseSchema,
    Logs.CreateProjectLogFeedbackError | Cause.TimeoutError,
    RuntimeContext
  >;
}

/**
 * Write traces, log events and feedback to a Braintrust project from a
 * deployed Worker or Function, with one credential.
 *
 * Writes reject redirects by default, and feedback is never retried or
 * redirected, so a span batch or a score is never delivered twice or to a
 * second origin. Set the retry and timeout of the group with
 * `Braintrust.transport`.
 *
 * ### Exporting Effect traces
 * **Example:** Forward a batch to an existing project
 * ```typescript
 * const project = Braintrust.Project.external(projectId);
 * const traces = yield* Braintrust.Traces.Write(project);
 * const ack = yield* traces.export(batch);
 * if (ack._tag === "Partial") {
 *   yield* Effect.logWarning(`${ack.rejectedSpans} spans rejected`);
 * }
 * ```
 *
 * ### Scoping the writer
 * **Example:** A writer key and a bounded transport for this group
 * ```typescript
 * Braintrust.Traces.WriteHttp.pipe(
 *   Layer.provide(
 *     Braintrust.runtimeCredentials({
 *       apiKey: writerKey,
 *       apiKeyBinding: "BRAINTRUST_TRACE_WRITER",
 *     }),
 *   ),
 *   Layer.provide(Braintrust.transport({ retry: false, timeout: "2 seconds" })),
 * );
 * ```
 *
 * @binding
 * @product Traces
 */
export interface Write extends Binding.Service<
  Write,
  "Braintrust.Traces.Write",
  (project: ProjectReference) => Effect.Effect<TraceWriter>
> {}
export const Write = Binding.Service<Write>("Braintrust.Traces.Write");

const acknowledge = ({ partialSuccess }: Logs.ExportOtelTracesResponse): ExportAcknowledgement => {
  const rejectedSpans = partialSuccess?.rejectedSpans ?? 0;
  const message = partialSuccess?.errorMessage || undefined;
  if (rejectedSpans > 0) return { _tag: "Partial", rejectedSpans, errorMessage: message };
  return message === undefined ? { _tag: "Accepted" } : { _tag: "Accepted", warning: message };
};

export const WriteHttp = Layer.effect(
  Write,
  Effect.gen(function* () {
    const auth = yield* bindBraintrust;
    const writes = writeTransport(auth.transport);
    const feedback = feedbackTransport(auth.transport);
    return Effect.fn(function* (project: ProjectReference) {
      const projectId = yield* project.id.asEffect();
      return {
        export: Effect.fnUntraced(function* (data: TraceData) {
          const parent = `project_id:${yield* projectId}`;
          const response = yield* auth.authorize(
            Logs.exportOtelTraces({ parent, resourceSpans: data.resourceSpans }),
            writes,
          );
          return acknowledge(response);
        }),
        insert: Effect.fnUntraced(function* (request: InsertProjectLogsRequest) {
          const project_id = yield* projectId;
          return yield* auth.authorize(
            Logs.createProjectLogInsert({ ...request, project_id }),
            writes,
          );
        }),
        feedback: Effect.fnUntraced(function* (request: FeedbackProjectLogsRequest) {
          const project_id = yield* projectId;
          return yield* auth.authorize(
            Logs.createProjectLogFeedback({ ...request, project_id }),
            feedback,
          );
        }),
      } satisfies TraceWriter;
    });
  }),
);
