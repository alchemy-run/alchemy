import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { ReadLibraryClient } from "./LibraryRead.ts";
import type { WriteLibraryClient } from "./LibraryWrite.ts";
import type { VideoLibrary } from "./VideoLibrary.ts";

/**
 * Binding that lets runtime code read, create, upload, change and delete
 * the videos and collections of a bunny.net Stream video library.
 *
 * The host gets the library's API key as a secret. Works on any host: a
 * bunny Edge Script, a Cloudflare Worker, a Lambda. Provide
 * {@link ReadWriteLibraryHttp} on the host. Bind {@link LibraryRead} instead
 * when the host only reads: it holds the read-only key.
 *
 * ### Reading and writing videos at runtime
 * **Example:** Upload a video and report its status from a Cloudflare Worker
 * ```typescript
 * import * as Bunny from "@alchemy.run/bunny";
 * import * as Cloudflare from "@alchemy.run/cloudflare";
 * import * as Effect from "effect/Effect";
 * import { HttpServerRequest } from "effect/http/HttpServerRequest";
 * import * as HttpServerResponse from "effect/http/HttpServerResponse";
 *
 * export const Videos = Bunny.Stream.VideoLibrary("Videos", {});
 *
 * export default class Api extends Cloudflare.Worker<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const videos = yield* Bunny.Stream.ReadWriteLibrary(Videos);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const request = yield* HttpServerRequest;
 *         const file = yield* request.arrayBuffer;
 *         const created = yield* videos.createVideo({ title: "Launch trailer" });
 *         yield* videos.uploadVideo(created.guid, file);
 *         // 0 created, 1 uploaded, 2 processing, 3 transcoding, 4 finished.
 *         const video = yield* videos.getVideo(created.guid);
 *         return yield* HttpServerResponse.json({ videoId: video.guid, status: video.status });
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Bunny.Stream.ReadWriteLibraryHttp)),
 * ) {}
 * ```
 *
 * @binding
 * @product Stream
 */
export interface LibraryReadWrite extends Binding.Service<
  LibraryReadWrite,
  "Bunny.Stream.LibraryReadWrite",
  (library: VideoLibrary) => Effect.Effect<ReadWriteLibraryClient>
> {}

export const LibraryReadWrite = Binding.Service<LibraryReadWrite>("Bunny.Stream.LibraryReadWrite");

/** Bind read and write access to a video library: `yield* Bunny.Stream.ReadWriteLibrary(library)`. */
export const ReadWriteLibrary = LibraryReadWrite;

/** Read and write operations on the videos and collections of the bound video library. */
export interface ReadWriteLibraryClient extends ReadLibraryClient, WriteLibraryClient {}
