import * as stream from "@distilled.cloud/bunny/stream";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { CreateVideo } from "./CreateVideo.ts";
import { makeHttpLibraryBinding } from "./LibraryHttp.ts";

/**
 * Runtime layer for {@link CreateVideo} over the Stream HTTP API. The host holds
 * the library's API key.
 *
 * @layer
 * @provides Bunny.Stream.CreateVideo
 * @product Stream
 */
export const CreateVideoHttp = Layer.effect(
  CreateVideo,
  Effect.suspend(() =>
    makeHttpLibraryBinding({
      access: "write",
      bind: (bind, library) => bind`Bunny.Stream.CreateVideo(${library})`,
      makeClient: (library) => (request: Omit<stream.CreateVideoRequest, "libraryId">) =>
        library.call(stream.createVideo, request),
    }),
  ),
);
