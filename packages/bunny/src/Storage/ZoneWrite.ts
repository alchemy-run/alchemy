import type {
  DeleteFileError,
  StorageStatus,
  UploadFileError,
  UploadFileRequest,
} from "@distilled.cloud/bunny/storage";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { StorageZone } from "./StorageZone.ts";

/**
 * Binding that lets runtime code upload and delete files in a bunny.net Edge
 * Storage zone.
 *
 * The host gets the zone's password as a secret. bunny.net has no write-only
 * credential: that password can also read the zone's files, even though this
 * client doesn't. Works on any host: a bunny Edge Script, a Cloudflare
 * Worker, a Lambda. Provide {@link WriteZoneHttp} on the host.
 *
 * ### Writing files at runtime
 * **Example:** Upload and delete from a Cloudflare Worker
 * ```typescript
 * import * as Bunny from "@alchemy.run/bunny";
 * import * as Cloudflare from "@alchemy.run/cloudflare";
 * import * as Effect from "effect/Effect";
 * import * as HttpServerResponse from "effect/http/HttpServerResponse";
 *
 * export const Uploads = Bunny.Storage.StorageZone("Uploads", {});
 *
 * export default class Api extends Cloudflare.Worker<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const uploads = yield* Bunny.Storage.WriteZone(Uploads);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         yield* uploads.uploadFile("notes/hello.txt", "Hello, World!");
 *         yield* uploads.deleteFile("notes/old.txt").pipe(
 *           Effect.catchTag("ObjectNotFound", () => Effect.void),
 *         );
 *         return HttpServerResponse.text("stored");
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Bunny.Storage.WriteZoneHttp)),
 * ) {}
 * ```
 *
 * **Example:** Have bunny.net verify the upload
 * ```typescript
 * // The body's SHA-256 in upper-case hex. A different body is refused.
 * yield* uploads.uploadFile("notes/hello.txt", "Hello, World!", { checksum }).pipe(
 *   Effect.catchTag("ChecksumMismatch", () => Effect.fail("corrupted in transit")),
 * );
 * ```
 *
 * @binding
 * @product Edge Storage
 */
export interface ZoneWrite extends Binding.Service<
  ZoneWrite,
  "Bunny.Storage.ZoneWrite",
  (zone: StorageZone) => Effect.Effect<WriteZoneClient>
> {}

export const ZoneWrite = Binding.Service<ZoneWrite>("Bunny.Storage.ZoneWrite");

/** Bind write access to a storage zone: `yield* Bunny.Storage.WriteZone(zone)`. */
export const WriteZone = ZoneWrite;

/** Options of {@link WriteZoneClient.uploadFile}. */
export interface UploadFileOptions {
  /**
   * SHA-256 of the body in upper-case hex. bunny.net stores nothing and the
   * upload fails with `ChecksumMismatch` when the body it received differs.
   */
  checksum?: string;
}

/** Write file operations on the bound storage zone. */
export interface WriteZoneClient {
  /**
   * Upload a file, replacing the one at the path. Missing directories are
   * created. The body is sent as it is, with no encoding.
   * @param path file relative to the zone root, e.g. `images/logo.png`
   */
  uploadFile(
    path: string,
    body: UploadFileRequest["body"],
    options?: UploadFileOptions,
  ): Effect.Effect<StorageStatus, UploadFileError, RuntimeContext>;
  /**
   * Delete a file, or a directory (a path ending in `/`) with everything in
   * it. Fails with `ObjectNotFound` when nothing is at the path.
   * @param path file or directory relative to the zone root
   */
  deleteFile(path: string): Effect.Effect<StorageStatus, DeleteFileError, RuntimeContext>;
}
