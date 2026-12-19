import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { StorageZone } from "./StorageZone.ts";
import type { ReadZoneClient } from "./ZoneRead.ts";
import type { WriteZoneClient } from "./ZoneWrite.ts";

/**
 * Binding that lets runtime code list, download, upload and delete the files
 * of a bunny.net Edge Storage zone.
 *
 * The host gets the zone's password as a secret. Works on any host: a bunny
 * Edge Script, a Cloudflare Worker, a Lambda. Provide
 * {@link ReadWriteZoneHttp} on the host. Bind {@link ZoneRead} instead when
 * the host only reads: it holds the read-only password.
 *
 * ### Reading and writing files at runtime
 * **Example:** Store a file and read it back from a Cloudflare Worker
 * ```typescript
 * import * as Bunny from "@alchemy.run/bunny";
 * import * as Cloudflare from "@alchemy.run/cloudflare";
 * import * as Effect from "effect/Effect";
 * import * as HttpServerResponse from "effect/http/HttpServerResponse";
 *
 * export const Files = Bunny.Storage.StorageZone("Files", {});
 *
 * export default class Api extends Cloudflare.Worker<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const files = yield* Bunny.Storage.ReadWriteZone(Files);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         yield* files.uploadFile("notes/hello.txt", "Hello, World!");
 *         const file = yield* files.downloadFile("notes/hello.txt");
 *         return HttpServerResponse.stream(file.body, { contentType: "text/plain" });
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Bunny.Storage.ReadWriteZoneHttp)),
 * ) {}
 * ```
 *
 * @binding
 * @product Edge Storage
 */
export interface ZoneReadWrite extends Binding.Service<
  ZoneReadWrite,
  "Bunny.Storage.ZoneReadWrite",
  (zone: StorageZone) => Effect.Effect<ReadWriteZoneClient>
> {}

export const ZoneReadWrite = Binding.Service<ZoneReadWrite>("Bunny.Storage.ZoneReadWrite");

/** Bind read and write access to a storage zone: `yield* Bunny.Storage.ReadWriteZone(zone)`. */
export const ReadWriteZone = ZoneReadWrite;

/** Read and write file operations on the bound storage zone. */
export interface ReadWriteZoneClient extends ReadZoneClient, WriteZoneClient {}
