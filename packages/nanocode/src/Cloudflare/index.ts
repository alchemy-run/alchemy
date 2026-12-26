import type { Sql } from "nanocode-ts/cloudflare";
import { full } from "./Modules.ts";
import * as Storage from "./Storage.ts";

/**
 * Store Nanocode sessions in the SQLite database of the current Durable Object.
 * Import a compiled module so the Worker never has to compile WebAssembly.
 *
 * Use the factory in `@alchemy.run/nanocode/Cloudflare/Storage` to select
 * a compact module for direct Claude or Codex sessions.
 *
 * ### Storing sessions
 * **Example:** Use the full build with AI.Process
 * ```ts
 * import { DurableObjectStorage } from "@alchemy.run/nanocode/Cloudflare";
 * const StorageLive = DurableObjectStorage();
 * ```
 *
 * Supply an observer as the second argument to measure SQLite statements, rows and duration.
 *
 * @layer
 * @provides Nanocode.Storage
 * @peer @alchemy.run/cloudflare
 */
export const DurableObjectStorage = (
  module: Storage.Module = full,
  observe?: (sample: Sql.Observation) => void,
) => Storage.DurableObjectStorage(module, observe);
export { Split, type SplitProps } from "./Split.ts";
export { Agent, type AgentProps, type AgentEgress } from "./Agent.ts";
export { ToolWorker, currentToolCall } from "./ToolWorker.ts";
export { AgentSessions } from "./AgentSessions.ts";
export { PdfPages } from "./PdfPages.ts";
export { Python } from "./Python.ts";
export {
  ReadSessions,
  ReadSessionsBinding,
  ReadSessionsHttp,
  type ReadSessionsClient,
} from "./ReadSessions.ts";
export {
  ReadWriteSessions,
  ReadWriteSessionsBinding,
  ReadWriteSessionsHttp,
  type ReadWriteSessionsClient,
} from "./ReadWriteSessions.ts";
