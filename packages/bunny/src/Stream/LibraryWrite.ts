import type {
  AddVideoCaptionError,
  AddVideoCaptionRequest,
  AddVideoCaptionResponse,
  AddVideoOutputCodecError,
  CleanupVideoResolutionsError,
  CleanupVideoResolutionsRequest,
  CleanupVideoResolutionsResponse,
  CollectionModel,
  CreateCollectionError,
  CreateVideoError,
  CreateVideoRequest,
  DeleteCollectionError,
  DeleteVideoCaptionError,
  DeleteVideoError,
  FetchVideoError,
  FetchVideoRequest,
  GetVideoStorageSizeError,
  GetVideoStorageSizeResponse,
  ReencodeVideoError,
  RepackageVideoError,
  RepackageVideoRequest,
  SetVideoThumbnailError,
  SetVideoThumbnailRequest,
  StatusModel,
  StatusModelOfVideoModel,
  TranscribeVideoError,
  TranscribeVideoRequest,
  TriggerVideoSmartActionsError,
  TriggerVideoSmartActionsRequest,
  TriggerVideoSmartActionsResponse,
  UpdateCollectionError,
  UpdateVideoError,
  UpdateVideoRequest,
  UploadVideoError,
  UploadVideoRequest,
  VideoModel,
} from "@distilled.cloud/bunny/stream";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { VideoLibrary } from "./VideoLibrary.ts";

/**
 * Binding that lets runtime code create, upload, change and delete the
 * videos and collections of a bunny.net Stream video library.
 *
 * The host gets the library's API key as a secret. bunny.net has no
 * write-only credential: that key can also read the library, even though
 * this client doesn't. Works on any host: a bunny Edge Script, a Cloudflare
 * Worker, a Lambda. Provide {@link WriteLibraryHttp} on the host.
 *
 * ### Uploading videos at runtime
 * **Example:** Create a video and upload its file from a Cloudflare Worker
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
 *     const videos = yield* Bunny.Stream.WriteLibrary(Videos);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const request = yield* HttpServerRequest;
 *         const file = yield* request.arrayBuffer;
 *         // A video is a record first, then takes one upload.
 *         const video = yield* videos.createVideo({ title: "Launch trailer" });
 *         yield* videos.uploadVideo(video.guid, file);
 *         return yield* HttpServerResponse.json({ videoId: video.guid });
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Bunny.Stream.WriteLibraryHttp)),
 * ) {}
 * ```
 *
 * **Example:** Upload a stream without buffering it
 * ```typescript
 * // bunny.net refuses a chunked upload: a stream goes out with its length.
 * const contentLength = Number(request.headers["content-length"]);
 * yield* videos.uploadVideo(video.guid, request.stream, { contentLength });
 * ```
 *
 * **Example:** Have bunny.net download the video from a URL
 * ```typescript
 * yield* videos.fetchVideo({
 *   url: "https://example.com/trailer.mp4",
 *   title: "Launch trailer",
 * });
 * ```
 *
 * ### Changing and deleting videos
 * **Example:** Rename a video, caption it, then delete it
 * ```typescript
 * yield* videos.updateVideo(videoId, { title: "Launch trailer (final)" });
 * yield* videos.addVideoCaption(videoId, "en", {
 *   label: "English",
 *   // The WebVTT file, base64 encoded.
 *   captionsFile: btoa("WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nHello\n"),
 * });
 * yield* videos.deleteVideo(videoId).pipe(
 *   Effect.catchTag("VideoNotFound", () => Effect.void),
 * );
 * ```
 *
 * ### Collections
 * **Example:** Create a collection and put a new video in it
 * ```typescript
 * const collection = yield* videos.createCollection("Trailers");
 * const video = yield* videos.createVideo({
 *   title: "Launch trailer",
 *   collectionId: collection.guid,
 * });
 * ```
 *
 * @binding
 * @product Stream
 */
export interface LibraryWrite extends Binding.Service<
  LibraryWrite,
  "Bunny.Stream.LibraryWrite",
  (library: VideoLibrary) => Effect.Effect<WriteLibraryClient>
> {}

export const LibraryWrite = Binding.Service<LibraryWrite>("Bunny.Stream.LibraryWrite");

/** Bind write access to a video library: `yield* Bunny.Stream.WriteLibrary(library)`. */
export const WriteLibrary = LibraryWrite;

/** Write operations on the videos and collections of the bound video library. */
export interface WriteLibraryClient {
  /**
   * Create a video record with no file yet. Upload its file with
   * {@link WriteLibraryClient.uploadVideo}.
   */
  createVideo(
    options: Omit<CreateVideoRequest, "libraryId">,
  ): Effect.Effect<VideoModel, CreateVideoError, RuntimeContext>;
  /**
   * Upload the file of a created video; encoding starts when it is in. The
   * body is sent as it is. A video takes one upload: a second fails with
   * `VideoAlreadyUploaded`. Give a `Stream` body its `contentLength`:
   * bunny.net refuses a chunked upload.
   * @param videoId GUID of the video
   */
  uploadVideo(
    videoId: string,
    body: UploadVideoRequest["body"],
    options?: Omit<UploadVideoRequest, "libraryId" | "videoId" | "body">,
  ): Effect.Effect<StatusModel, UploadVideoError, RuntimeContext>;
  /** Create a video from a file bunny.net downloads from `url`. */
  fetchVideo(
    options: Omit<FetchVideoRequest, "libraryId">,
  ): Effect.Effect<StatusModel, FetchVideoError, RuntimeContext>;
  /**
   * Change a video's title, collection, chapters, moments or meta tags. A
   * member left out is left as it is. Update before the upload or once the
   * video is encoded (status 4): bunny.net's encoder writes the video back
   * when it finishes, and an update that lands just then is lost.
   * @param videoId GUID of the video
   */
  updateVideo(
    videoId: string,
    options: Omit<UpdateVideoRequest, "libraryId" | "videoId">,
  ): Effect.Effect<StatusModelOfVideoModel, UpdateVideoError, RuntimeContext>;
  /**
   * Delete a video and its files. This cannot be undone.
   * @param videoId GUID of the video
   */
  deleteVideo(videoId: string): Effect.Effect<StatusModel, DeleteVideoError, RuntimeContext>;
  /**
   * Set a video's thumbnail: `thumbnailUrl` names a generated one
   * (`thumbnail_1.jpg`) or a URL bunny.net fetches, `body` is the image itself.
   * @param videoId GUID of the video
   */
  setVideoThumbnail(
    videoId: string,
    source: Omit<SetVideoThumbnailRequest, "libraryId" | "videoId">,
  ): Effect.Effect<StatusModel, SetVideoThumbnailError, RuntimeContext>;
  /**
   * Add a caption track to a video, replacing the one of that language.
   * @param videoId GUID of the video
   * @param srclang language shortcode of the track, e.g. `en`
   */
  addVideoCaption(
    videoId: string,
    srclang: string,
    caption: Omit<AddVideoCaptionRequest, "libraryId" | "videoId" | "srclang">,
  ): Effect.Effect<AddVideoCaptionResponse, AddVideoCaptionError, RuntimeContext>;
  /**
   * Delete a caption track of a video.
   * @param videoId GUID of the video
   * @param srclang language shortcode of the track, e.g. `en`
   */
  deleteVideoCaption(
    videoId: string,
    srclang: string,
  ): Effect.Effect<StatusModel, DeleteVideoCaptionError, RuntimeContext>;
  /**
   * Encode a video again from its original file. Premium encoding is billed
   * per minute, and a library that transcribes bills the transcription again.
   * @param videoId GUID of the video
   */
  reencodeVideo(videoId: string): Effect.Effect<VideoModel, ReencodeVideoError, RuntimeContext>;
  /**
   * Repackage a video from its segments without transcoding, to apply
   * enterprise DRM.
   * @param videoId GUID of the video
   */
  repackageVideo(
    videoId: string,
    options?: Omit<RepackageVideoRequest, "libraryId" | "videoId">,
  ): Effect.Effect<VideoModel, RepackageVideoError, RuntimeContext>;
  /**
   * Queue transcription of a video. Billed per minute transcribed.
   * @param videoId GUID of the video
   */
  transcribeVideo(
    videoId: string,
    options?: Omit<TranscribeVideoRequest, "libraryId" | "videoId">,
  ): Effect.Effect<StatusModel, TranscribeVideoError, RuntimeContext>;
  /**
   * Generate a title, description, chapters or moments for a captioned
   * video. Billed as transcription, even when the library has smart actions off.
   * @param videoId GUID of the video
   */
  triggerVideoSmartActions(
    videoId: string,
    options: Omit<TriggerVideoSmartActionsRequest, "libraryId" | "videoId">,
  ): Effect.Effect<TriggerVideoSmartActionsResponse, TriggerVideoSmartActionsError, RuntimeContext>;
  /**
   * Encode an encoded video with one more codec the library has enabled.
   * Needs premium encoding, billed per minute: fails with
   * `PremiumEncodingRequired` without it.
   * @param videoId GUID of the video
   * @param outputCodecId id of the codec, one the library already has enabled
   */
  addVideoOutputCodec(
    videoId: string,
    outputCodecId: number,
  ): Effect.Effect<VideoModel, AddVideoOutputCodecError, RuntimeContext>;
  /**
   * Delete the stored resolutions of a video the library no longer has
   * configured, or the ones named. This cannot be undone; `dryRun` reports
   * what would go.
   * @param videoId GUID of the video
   */
  cleanupVideoResolutions(
    videoId: string,
    options?: Omit<CleanupVideoResolutionsRequest, "libraryId" | "videoId">,
  ): Effect.Effect<CleanupVideoResolutionsResponse, CleanupVideoResolutionsError, RuntimeContext>;
  /**
   * The bytes a video stores, by rendition. bunny.net refuses this read to
   * the library's read-only key, which is why it is here.
   * @param videoId GUID of the video
   */
  getVideoStorageSize(
    videoId: string,
  ): Effect.Effect<GetVideoStorageSizeResponse, GetVideoStorageSizeError, RuntimeContext>;
  /**
   * Create a collection. Names are not unique in a library.
   * @param name name of the collection, at most 255 characters
   */
  createCollection(
    name: string,
  ): Effect.Effect<CollectionModel, CreateCollectionError, RuntimeContext>;
  /**
   * Rename a collection.
   * @param collectionId GUID of the collection
   */
  updateCollection(
    collectionId: string,
    name: string,
  ): Effect.Effect<StatusModel, UpdateCollectionError, RuntimeContext>;
  /**
   * Delete a collection with every video in it. This cannot be undone.
   * @param collectionId GUID of the collection
   */
  deleteCollection(
    collectionId: string,
  ): Effect.Effect<StatusModel, DeleteCollectionError, RuntimeContext>;
}
