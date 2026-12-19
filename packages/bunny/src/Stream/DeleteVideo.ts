import type { DeleteVideoError, StatusModel } from "@distilled.cloud/bunny/stream";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { VideoLibrary } from "./VideoLibrary.ts";

/**
 * Binding that lets runtime code delete a video of a bunny.net Stream video
 * library with its files. This cannot be undone.
 *
 * The host gets the library's API key as a secret: bunny.net has no narrower
 * one that writes. Works on any host: a bunny Edge Script, a Cloudflare
 * Worker, a Lambda. Provide {@link DeleteVideoHttp} on the host.
 *
 * ### Deleting a video at runtime
 * **Example:** DeleteVideo from a Cloudflare Worker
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
 *     const deleteVideo = yield* Bunny.Stream.DeleteVideo(Videos);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const request = yield* HttpServerRequest;
 *         const url = new URL(request.url, "http://worker");
 *         yield* deleteVideo(url.searchParams.get("id") ?? "");
 *         return HttpServerResponse.empty({ status: 204 });
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Bunny.Stream.DeleteVideoHttp)),
 * ) {}
 * ```
 *
 * @binding
 * @product Stream
 */
export interface DeleteVideo extends Binding.Service<
  DeleteVideo,
  "Bunny.Stream.DeleteVideo",
  (
    library: VideoLibrary,
  ) => Effect.Effect<
    (videoId: string) => Effect.Effect<StatusModel, DeleteVideoError, RuntimeContext>
  >
> {}

export const DeleteVideo = Binding.Service<DeleteVideo>("Bunny.Stream.DeleteVideo");
