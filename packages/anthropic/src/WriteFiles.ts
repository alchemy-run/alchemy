import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { WriteFilesClient } from "./internal/FilesClient.ts";

export type { UploadFileOptions, WriteFilesClient } from "./internal/FilesClient.ts";

/**
 * Upload files to your workspace from your own code, and delete them: a
 * PDF a user attached, a dataset for a session to work on.
 *
 * An uploaded file gets an id (`file_…`). Reference it from a message
 * (`{ type: "document", source: { type: "file", file_id } }`) or mount it in
 * a session, instead of sending its bytes with every request.
 *
 * Files are not deleted when the stack is destroyed. Delete them yourself,
 * or upload with `expiresInSeconds`.
 *
 * ### Uploading a file
 * **Example:** Upload a request body
 * ```typescript
 * export default class Api extends Cloudflare.Worker<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const files = yield* Anthropic.WriteFiles();
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const request = yield* HttpServerRequest;
 *         const bytes = new Uint8Array(yield* request.arrayBuffer);
 *         const file = yield* files.upload({
 *           file: new File([bytes], "report.pdf", { type: "application/pdf" }),
 *           expiresInSeconds: 3600,
 *         });
 *         return yield* HttpServerResponse.json({ fileId: file.id });
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Anthropic.WriteFilesHttp)),
 * ) {}
 * ```
 *
 * ### Deleting a file
 * **Example:** Delete a file by id
 * ```typescript
 * yield* files.delete(file.id);
 * ```
 *
 * @binding
 * @product Files
 */
export interface WriteFiles extends Binding.Service<
  WriteFiles,
  "Anthropic.WriteFiles",
  () => Effect.Effect<WriteFilesClient>
> {}

export const WriteFiles = Binding.Service<WriteFiles>("Anthropic.WriteFiles");
