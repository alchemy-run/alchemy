import type {
  CollectionModel,
  GetCollectionError,
  GetCollectionRequest,
  GetOEmbedError,
  GetOEmbedRequest,
  GetVideoError,
  GetVideoHeatmapError,
  GetVideoPlayDataError,
  GetVideoPlayDataRequest,
  GetVideoResolutionsError,
  GetVideoResolutionsResponse,
  GetVideoStatisticsError,
  GetVideoStatisticsRequest,
  ListCollectionsError,
  ListCollectionsRequest,
  ListVideosError,
  ListVideosRequest,
  VideoHeatmapModel,
  VideoModel,
  VideoOEmbedModel,
  VideoPlayDataModel,
  VideoStatisticsModel,
} from "@distilled.cloud/bunny/stream";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type * as Stream from "effect/Stream";
import type { VideoLibrary } from "./VideoLibrary.ts";

/**
 * Binding that lets runtime code read the videos and collections of a
 * bunny.net Stream video library, and nothing else.
 *
 * The host gets the library's read-only API key as a secret, so the
 * credential it holds can't create, upload, change or delete a video. Works
 * on any host: a bunny Edge Script, a Cloudflare Worker, a Lambda. Provide
 * {@link ReadLibraryHttp} on the host.
 *
 * ### Reading videos at runtime
 * **Example:** List videos and read one from a Cloudflare Worker
 * ```typescript
 * import * as Bunny from "@alchemy.run/bunny";
 * import * as Cloudflare from "@alchemy.run/cloudflare";
 * import * as Effect from "effect/Effect";
 * import * as HttpServerResponse from "effect/http/HttpServerResponse";
 * import * as Stream from "effect/Stream";
 *
 * export const Videos = Bunny.Stream.VideoLibrary("Videos", {});
 *
 * export default class Api extends Cloudflare.Worker<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const videos = yield* Bunny.Stream.ReadLibrary(Videos);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         // Every page of the library, newest first.
 *         const all = yield* Stream.runCollect(videos.listVideos({ orderBy: "date" }));
 *         const [latest] = all;
 *         if (latest === undefined) return HttpServerResponse.empty({ status: 404 });
 *         const video = yield* videos.getVideo(latest.guid);
 *         return yield* HttpServerResponse.json({
 *           count: all.length,
 *           title: video.title,
 *           seconds: video.length,
 *         });
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Bunny.Stream.ReadLibraryHttp)),
 * ) {}
 * ```
 *
 * **Example:** Answer a missing video with a 404
 * ```typescript
 * const video = yield* videos.getVideo(videoId).pipe(
 *   Effect.catchTag("VideoNotFound", () => Effect.succeed(undefined)),
 * );
 * if (video === undefined) return HttpServerResponse.empty({ status: 404 });
 * return yield* HttpServerResponse.json({ title: video.title, status: video.status });
 * ```
 *
 * ### Playback and statistics
 * **Example:** Playback URLs and the embed markup of a video
 * ```typescript
 * const play = yield* videos.getVideoPlayData(videoId);
 * const embed = yield* videos.getOEmbed(videoId, { maxWidth: 640 });
 * return yield* HttpServerResponse.json({
 *   playlist: play.videoPlaylistUrl,
 *   thumbnail: play.thumbnailUrl,
 *   html: embed.html,
 * });
 * ```
 *
 * **Example:** Views of one video over the last 30 days
 * ```typescript
 * const statistics = yield* videos.getVideoStatistics({ videoGuid: videoId });
 * const views = Object.values(statistics.viewsChart ?? {}).reduce<number>(
 *   (total, count) => total + (count ?? 0),
 *   0,
 * );
 * ```
 *
 * @binding
 * @product Stream
 */
export interface LibraryRead extends Binding.Service<
  LibraryRead,
  "Bunny.Stream.LibraryRead",
  (library: VideoLibrary) => Effect.Effect<ReadLibraryClient>
> {}

export const LibraryRead = Binding.Service<LibraryRead>("Bunny.Stream.LibraryRead");

/** Bind read access to a video library: `yield* Bunny.Stream.ReadLibrary(library)`. */
export const ReadLibrary = LibraryRead;

/** Read-only operations on the videos and collections of the bound video library. */
export interface ReadLibraryClient {
  /**
   * Read a video. Fails with `VideoNotFound` when the library has no such video.
   * @param videoId GUID of the video
   */
  getVideo(videoId: string): Effect.Effect<VideoModel, GetVideoError, RuntimeContext>;
  /**
   * Every video of the library as a stream, fetched a page at a time as it
   * is consumed.
   * @param options filter (`search`, `collection`), order (`orderBy`) and page size (`itemsPerPage`)
   */
  listVideos(
    options?: Omit<ListVideosRequest, "libraryId">,
  ): Stream.Stream<VideoModel, ListVideosError, RuntimeContext>;
  /**
   * Playback URLs and player settings of a video. A library with token
   * authentication needs a signed `token` and its `expires`.
   * @param videoId GUID of the video
   */
  getVideoPlayData(
    videoId: string,
    options?: Omit<GetVideoPlayDataRequest, "libraryId" | "videoId">,
  ): Effect.Effect<VideoPlayDataModel, GetVideoPlayDataError, RuntimeContext>;
  /**
   * The attention heatmap of a video: segment index to intensity (0-100).
   * @param videoId GUID of the video
   */
  getVideoHeatmap(
    videoId: string,
  ): Effect.Effect<VideoHeatmapModel, GetVideoHeatmapError, RuntimeContext>;
  /**
   * Views and watch time of the library, or of one video with `videoGuid`.
   * The last 30 days unless `dateFrom` / `dateTo` say otherwise.
   */
  getVideoStatistics(
    options?: Omit<GetVideoStatisticsRequest, "libraryId">,
  ): Effect.Effect<VideoStatisticsModel, GetVideoStatisticsError, RuntimeContext>;
  /**
   * The resolutions a video is encoded to, as the playlist and storage have
   * them. bunny.net answers a server error until the video has a rendition.
   * @param videoId GUID of the video
   */
  getVideoResolutions(
    videoId: string,
  ): Effect.Effect<GetVideoResolutionsResponse, GetVideoResolutionsError, RuntimeContext>;
  /**
   * oEmbed data of a video: the `<iframe>` markup of its player, sized to
   * fit `maxWidth` / `maxHeight`.
   * @param videoId GUID of the video
   */
  getOEmbed(
    videoId: string,
    options?: Omit<GetOEmbedRequest, "url">,
  ): Effect.Effect<VideoOEmbedModel, GetOEmbedError, RuntimeContext>;
  /**
   * Every collection of the library as a stream, fetched a page at a time.
   * @param options filter (`search`), order (`orderBy`) and page size (`itemsPerPage`)
   */
  listCollections(
    options?: Omit<ListCollectionsRequest, "libraryId">,
  ): Stream.Stream<CollectionModel, ListCollectionsError, RuntimeContext>;
  /**
   * Read a collection. Fails with `CollectionNotFound` when the library has
   * no such collection.
   * @param collectionId GUID of the collection
   */
  getCollection(
    collectionId: string,
    options?: Omit<GetCollectionRequest, "libraryId" | "collectionId">,
  ): Effect.Effect<CollectionModel, GetCollectionError, RuntimeContext>;
}
