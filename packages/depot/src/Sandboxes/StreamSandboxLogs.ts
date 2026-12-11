import type * as Api from "@distilled.cloud/depot/sandboxes";
import * as Binding from "alchemy/Binding";
import type { Output } from "alchemy/Output";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type * as Stream from "effect/Stream";

export type StreamSandboxLogsRequest = Omit<Api.StreamSandboxLogsRequest, "sandbox">;

export interface StreamSandboxLogs extends Binding.Service<
  StreamSandboxLogs,
  "Depot.Sandboxes.StreamSandboxLogs",
  (
    sandboxId: string | Output<string, RuntimeContext>,
  ) => Effect.Effect<
    (
      request: StreamSandboxLogsRequest,
    ) => Stream.Stream<Api.SandboxLogEntry, Api.StreamSandboxLogsError, RuntimeContext>,
    never,
    RuntimeContext
  >
> {}

/**
 * Follow a sandbox's logs and optionally replay recent entries. Interrupt the
 * stream when the consumer no longer needs it.
 * Provide `StreamSandboxLogsHttp` with credentials scoped to the target where Depot supports it.
 *
 * ### Calling Depot
 * **Example:** Follow a sandbox's logs and optionally replay recent entries
 * ```typescript
 * const logs = yield* Depot.Sandboxes.StreamSandboxLogs(sandbox.sandboxId);
 * const first = yield* logs({ replay: "all" }).pipe(Stream.runHead);
 * ```
 *
 * @binding
 * @product Sandboxes
 */
export const StreamSandboxLogs = Binding.Service<StreamSandboxLogs>(
  "Depot.Sandboxes.StreamSandboxLogs",
);
