import type {
  StatusModel,
  UploadVideoError,
  UploadVideoRequest,
} from "@distilled.cloud/bunny/stream";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { VideoLibrary } from "./VideoLibrary.ts";

/**
 * Binding that lets runtime code upload the file of a created video of a
 * bunny.net Stream video library. The body is sent as it is, and encoding
 * starts when it is in. A video takes one upload: a second fails with
 * `VideoAlreadyUploaded`. Give a `Stream` body its `contentLength`:
 * bunny.net refuses a chunked upload.
 *
 * The host gets the library's API key as a secret: bunny.net has no narrower
 * one that writes. Works on any host: a bunny Edge Script, a Cloudflare
 * Worker, a Lambda. Provide {@link UploadVideoHttp} on the host.
 *
 * ### Uploading a video at runtime
 * **Example:** UploadVideo from a Cloudflare Worker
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
 *     const uploadVideo = yield* Bunny.Stream.UploadVideo(Videos);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const request = yield* HttpServerRequest;
 *         const url = new URL(request.url, "http://worker");
 *         // The request body goes to bunny.net as it arrives, with its length.
 *         yield* uploadVideo({
 *           videoId: url.searchParams.get("id") ?? "",
 *           body: request.stream,
 *           contentLength: Number(request.headers["content-length"]),
 *         });
 *         return HttpServerResponse.empty({ status: 204 });
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Bunny.Stream.UploadVideoHttp)),
 * ) {}
 * ```
 *
 * @binding
 * @product Stream
 */
export interface UploadVideo extends Binding.Service<
  UploadVideo,
  "Bunny.Stream.UploadVideo",
  (
    library: VideoLibrary,
  ) => Effect.Effect<
    (
      request: Omit<UploadVideoRequest, "libraryId">,
    ) => Effect.Effect<StatusModel, UploadVideoError, RuntimeContext>
  >
> {}

export const UploadVideo = Binding.Service<UploadVideo>("Bunny.Stream.UploadVideo");
