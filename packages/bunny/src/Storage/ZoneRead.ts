import type {
  DownloadFileError,
  DownloadFileResponse,
  ListFilesError,
  StorageObject,
} from "@distilled.cloud/bunny/storage";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { StorageZone } from "./StorageZone.ts";

/**
 * Binding that lets runtime code list and download the files of a bunny.net
 * Edge Storage zone, and nothing else.
 *
 * The host gets the zone's read-only password as a secret, so the credential
 * it holds can't upload or delete. Works on any host: a bunny Edge Script, a
 * Cloudflare Worker, a Lambda. Provide {@link ReadZoneHttp} on the host.
 *
 * ### Reading files at runtime
 * **Example:** List and download from a Cloudflare Worker
 * ```typescript
 * import * as Bunny from "@alchemy.run/bunny";
 * import * as Cloudflare from "@alchemy.run/cloudflare";
 * import * as Effect from "effect/Effect";
 * import * as HttpServerResponse from "effect/http/HttpServerResponse";
 * import * as Stream from "effect/Stream";
 *
 * export const Assets = Bunny.Storage.StorageZone("Assets", {});
 *
 * export default class Api extends Cloudflare.Worker<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const assets = yield* Bunny.Storage.ReadZone(Assets);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const files = yield* assets.listFiles("images/");
 *         const logo = yield* assets.downloadFile("images/logo.png");
 *         const bytes = yield* Stream.runCollect(logo.body);
 *         return yield* HttpServerResponse.json({
 *           files: files.map((file) => file.ObjectName),
 *           logoChunks: bytes.length,
 *         });
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Bunny.Storage.ReadZoneHttp)),
 * ) {}
 * ```
 *
 * **Example:** Answer a missing file with a 404
 * ```typescript
 * const file = yield* assets.downloadFile("images/missing.png").pipe(
 *   Effect.catchTag("ObjectNotFound", () => Effect.succeed(undefined)),
 * );
 * if (file === undefined) return HttpServerResponse.empty({ status: 404 });
 * return HttpServerResponse.stream(file.body, { contentType: file.contentType });
 * ```
 *
 * @binding
 * @product Edge Storage
 */
export interface ZoneRead extends Binding.Service<
  ZoneRead,
  "Bunny.Storage.ZoneRead",
  (zone: StorageZone) => Effect.Effect<ReadZoneClient>
> {}

export const ZoneRead = Binding.Service<ZoneRead>("Bunny.Storage.ZoneRead");

/** Bind read access to a storage zone: `yield* Bunny.Storage.ReadZone(zone)`. */
export const ReadZone = ZoneRead;

/** Read-only file operations on the bound storage zone. */
export interface ReadZoneClient {
  /**
   * List the files and directories directly inside a directory.
   * @param path directory relative to the zone root, e.g. `images/`; omit for the root
   */
  listFiles(path?: string): Effect.Effect<StorageObject[], ListFilesError, RuntimeContext>;
  /**
   * Download a file. `body` is a stream of the file's bytes, read as it is
   * consumed. Fails with `ObjectNotFound` when no file is at the path.
   * @param path file relative to the zone root, e.g. `images/logo.png`
   */
  downloadFile(
    path: string,
  ): Effect.Effect<DownloadFileResponse, DownloadFileError, RuntimeContext>;
}
