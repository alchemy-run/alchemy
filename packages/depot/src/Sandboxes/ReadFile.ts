import type * as Api from "@distilled.cloud/depot/sandboxes";
import * as Binding from "alchemy/Binding";
import type { Output } from "alchemy/Output";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type * as Stream from "effect/Stream";

export type ReadFileRequest = Omit<Api.ReadFileRequest, "sandbox">;

export interface ReadFile extends Binding.Service<
  ReadFile,
  "Depot.Sandboxes.ReadFile",
  (
    sandboxId: string | Output<string, RuntimeContext>,
  ) => Effect.Effect<
    (request: ReadFileRequest) => Stream.Stream<Api.FileChunk, Api.ReadFileError, RuntimeContext>,
    never,
    RuntimeContext
  >
> {}

/**
 * Stream a file from a Depot sandbox as ordered base64-encoded chunks.
 * Provide `ReadFileHttp` with credentials scoped to the target where Depot supports it.
 *
 * ### Calling Depot
 * **Example:** Stream a file from a Depot sandbox as ordered base64-encoded chunks
 * ```typescript
 * const readFile = yield* Depot.Sandboxes.ReadFile(sandbox.sandboxId);
 * const chunks = yield* readFile({ path: "/etc/os-release" }).pipe(Stream.runCollect);
 * ```
 *
 * @binding
 * @product Sandboxes
 */
export const ReadFile = Binding.Service<ReadFile>("Depot.Sandboxes.ReadFile");
