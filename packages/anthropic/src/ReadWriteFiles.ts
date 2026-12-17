import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { ReadFilesClient, WriteFilesClient } from "./internal/FilesClient.ts";

/** Read, upload and delete files in the workspace. */
export interface ReadWriteFilesClient extends ReadFilesClient, WriteFilesClient {}

/**
 * Read, upload and delete the files in your workspace from your own code:
 * {@link ReadFiles} and {@link WriteFiles} in one client.
 *
 * ### Using files
 * **Example:** Upload a file, then read it back
 * ```typescript
 * const files = yield* Anthropic.ReadWriteFiles();
 * // in fetch:
 * const uploaded = yield* files.upload({
 *   file: new File(["id,total\n1,42\n"], "orders.csv", { type: "text/csv" }),
 * });
 * const metadata = yield* files.get(uploaded.id);
 * ```
 *
 * @binding
 * @product Files
 */
export interface ReadWriteFiles extends Binding.Service<
  ReadWriteFiles,
  "Anthropic.ReadWriteFiles",
  () => Effect.Effect<ReadWriteFilesClient>
> {}

export const ReadWriteFiles = Binding.Service<ReadWriteFiles>("Anthropic.ReadWriteFiles");
