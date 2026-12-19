import type {
  CreateVideoError,
  CreateVideoRequest,
  VideoModel,
} from "@distilled.cloud/bunny/stream";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { VideoLibrary } from "./VideoLibrary.ts";

/**
 * Binding that lets runtime code create a video record in a bunny.net Stream
 * video library. The record has no file yet: upload one with
 * {@link UploadVideo}.
 *
 * The host gets the library's API key as a secret: bunny.net has no narrower
 * one that writes. Works on any host: a bunny Edge Script, a Cloudflare
 * Worker, a Lambda. Provide {@link CreateVideoHttp} on the host.
 *
 * ### Creating a video at runtime
 * **Example:** CreateVideo from a Cloudflare Worker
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
 *     const createVideo = yield* Bunny.Stream.CreateVideo(Videos);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const request = yield* HttpServerRequest;
 *         const url = new URL(request.url, "http://worker");
 *         const video = yield* createVideo({ title: url.searchParams.get("title") ?? "Untitled" });
 *         return yield* HttpServerResponse.json({ videoId: video.guid });
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Bunny.Stream.CreateVideoHttp)),
 * ) {}
 * ```
 *
 * @binding
 * @product Stream
 */
export interface CreateVideo extends Binding.Service<
  CreateVideo,
  "Bunny.Stream.CreateVideo",
  (
    library: VideoLibrary,
  ) => Effect.Effect<
    (
      request: Omit<CreateVideoRequest, "libraryId">,
    ) => Effect.Effect<VideoModel, CreateVideoError, RuntimeContext>
  >
> {}

export const CreateVideo = Binding.Service<CreateVideo>("Bunny.Stream.CreateVideo");
