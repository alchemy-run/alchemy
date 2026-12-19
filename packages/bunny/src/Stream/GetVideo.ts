import type { GetVideoError, VideoModel } from "@distilled.cloud/bunny/stream";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { VideoLibrary } from "./VideoLibrary.ts";

/**
 * Binding that lets runtime code read one video of a bunny.net Stream video
 * library by its id: its title, status, length and URLs. Fails with
 * `VideoNotFound` when the library has no such video.
 *
 * The host gets the library's read-only API key as a secret. Works on any
 * host: a bunny Edge Script, a Cloudflare Worker, a Lambda. Provide
 * {@link GetVideoHttp} on the host.
 *
 * ### Reading a video at runtime
 * **Example:** GetVideo from a Cloudflare Worker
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
 *     const getVideo = yield* Bunny.Stream.GetVideo(Videos);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const request = yield* HttpServerRequest;
 *         const url = new URL(request.url, "http://worker");
 *         const video = yield* getVideo(url.searchParams.get("id") ?? "").pipe(
 *           Effect.catchTag("VideoNotFound", () => Effect.succeed(undefined)),
 *         );
 *         if (video === undefined) return HttpServerResponse.empty({ status: 404 });
 *         return yield* HttpServerResponse.json({ title: video.title, status: video.status });
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Bunny.Stream.GetVideoHttp)),
 * ) {}
 * ```
 *
 * @binding
 * @product Stream
 */
export interface GetVideo extends Binding.Service<
  GetVideo,
  "Bunny.Stream.GetVideo",
  (
    library: VideoLibrary,
  ) => Effect.Effect<(videoId: string) => Effect.Effect<VideoModel, GetVideoError, RuntimeContext>>
> {}

export const GetVideo = Binding.Service<GetVideo>("Bunny.Stream.GetVideo");
