import type * as Api from "@distilled.cloud/depot/sandboxes";
import * as Binding from "alchemy/Binding";
import type { Output } from "alchemy/Output";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type * as Stream from "effect/Stream";

export type RunCommandRequest = Omit<Api.RunCommandRequest, "sandbox" | "cmd"> & {
  /** Executable to run in the sandbox. */
  cmd: string;
};

export interface RunCommand extends Binding.Service<
  RunCommand,
  "Depot.Sandboxes.RunCommand",
  (
    sandboxId: string | Output<string, RuntimeContext>,
  ) => Effect.Effect<
    (
      request: RunCommandRequest,
    ) => Stream.Stream<Api.SandboxCommandExecutionEvent, Api.RunCommandError, RuntimeContext>,
    never,
    RuntimeContext
  >
> {}

/**
 * Stream command events from a Depot sandbox. Supply the sandbox ID and
 * provide `RunCommandHttp` with Depot credentials at runtime.
 *
 * ### Running a command
 * **Example:** Inspect the Node.js version in a sandbox
 * ```typescript
 * const runCommand = yield* Depot.Sandboxes.RunCommand(sandboxId);
 * const events = yield* runCommand({ cmd: "node", args: ["--version"] }).pipe(Stream.runCollect);
 * ```
 *
 * @binding
 * @product Sandboxes
 */
export const RunCommand = Binding.Service<RunCommand>("Depot.Sandboxes.RunCommand");
