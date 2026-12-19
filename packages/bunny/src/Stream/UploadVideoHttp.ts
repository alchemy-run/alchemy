import * as stream from "@distilled.cloud/bunny/stream";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { makeHttpLibraryBinding } from "./LibraryHttp.ts";
import { UploadVideo } from "./UploadVideo.ts";

/**
 * Runtime layer for {@link UploadVideo} over the Stream HTTP API. The host holds
 * the library's API key.
 *
 * @layer
 * @provides Bunny.Stream.UploadVideo
 * @product Stream
 */
export const UploadVideoHttp = Layer.effect(
  UploadVideo,
  Effect.suspend(() =>
    makeHttpLibraryBinding({
      access: "write",
      bind: (bind, library) => bind`Bunny.Stream.UploadVideo(${library})`,
      makeClient: (library) => (request: Omit<stream.UploadVideoRequest, "libraryId">) =>
        library.call(stream.uploadVideo, request),
    }),
  ),
);
