import type { ListVideosError, ListVideosRequest, VideoModel } from "@distilled.cloud/bunny/stream";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type * as Stream from "effect/Stream";
import type { VideoLibrary } from "./VideoLibrary.ts";

/**
 * Binding that lets runtime code list the videos of a bunny.net Stream video
 * library as a stream, fetched a page at a time as it is consumed. Filter
 * with `search` and `collection`, order with `orderBy`.
 *
 * The host gets the library's read-only API key as a secret. Works on any
 * host: a bunny Edge Script, a Cloudflare Worker, a Lambda. Provide
 * {@link ListVideosHttp} on the host.
 *
 * ### Listing videos at runtime
 * **Example:** ListVideos from a Cloudflare Worker
 * ```typescript
 * import * as Bunny from "@alchemy.run/bunny";
 * import * as Cloudflare from "@alchemy.run/cloudflare";
 * import * as Effect from "effect/Effect";
 * import { HttpServerRequest } from "effect/http/HttpServerRequest";
 * import * as HttpServerResponse from "effect/http/HttpServerResponse";
 * import * as Stream from "effect/Stream";
 *
 * export const Videos = Bunny.Stream.VideoLibrary("Videos", {});
 *
 * export default class Api extends Cloudflare.Worker<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const listVideos = yield* Bunny.Stream.ListVideos(Videos);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const request = yield* HttpServerRequest;
 *         const url = new URL(request.url, "http://worker");
 *         const videos = yield* Stream.runCollect(
 *           listVideos({ search: url.searchParams.get("q") ?? undefined }),
 *         );
 *         return yield* HttpServerResponse.json(
 *           videos.map((video) => ({ videoId: video.guid, title: video.title })),
 *         );
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Bunny.Stream.ListVideosHttp)),
 * ) {}
 * ```
 *
 * @binding
 * @product Stream
 */
export interface ListVideos extends Binding.Service<
  ListVideos,
  "Bunny.Stream.ListVideos",
  (
    library: VideoLibrary,
  ) => Effect.Effect<
    (
      request?: Omit<ListVideosRequest, "libraryId">,
    ) => Stream.Stream<VideoModel, ListVideosError, RuntimeContext>
  >
> {}

export const ListVideos = Binding.Service<ListVideos>("Bunny.Stream.ListVideos");
