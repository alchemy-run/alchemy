import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { ReadFilesClient } from "./internal/FilesClient.ts";

export type { FileMetadata, ReadFilesClient } from "./internal/FilesClient.ts";

/**
 * Read the files in your workspace from your own code: look up what a user
 * uploaded, or download what a session's tools wrote.
 *
 * Files belong to the workspace of the API key, not to a stack: a file has
 * no metadata to mark who made it, so `list()` returns every file in the
 * workspace.
 *
 * Claude API keys have no scopes, so the split between reading and writing
 * is in the client your code gets, not in what the host's key could do.
 *
 * ### Reading files
 * **Example:** Look a file up
 * ```typescript
 * const files = yield* Anthropic.ReadFiles();
 * // in fetch:
 * const file = yield* files.get(fileId);
 * ```
 *
 * **Example:** Download what a tool produced
 * ```typescript
 * const bytes = yield* files.download(fileId).pipe(Stream.runCollect);
 * ```
 *
 * @binding
 * @product Files
 */
export interface ReadFiles extends Binding.Service<
  ReadFiles,
  "Anthropic.ReadFiles",
  () => Effect.Effect<ReadFilesClient>
> {}

export const ReadFiles = Binding.Service<ReadFiles>("Anthropic.ReadFiles");
