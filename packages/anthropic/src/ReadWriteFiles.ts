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
 * export default class Api extends Cloudflare.Worker<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const files = yield* Anthropic.ReadWriteFiles();
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const uploaded = yield* files.upload({
 *           file: new File(["id,total\n1,42\n"], "orders.csv", { type: "text/csv" }),
 *         });
 *         const metadata = yield* files.get(uploaded.id);
 *         return yield* HttpServerResponse.json(metadata);
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Anthropic.ReadWriteFilesHttp)),
 * ) {}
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
