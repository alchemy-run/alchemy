import * as stream from "@distilled.cloud/bunny/stream";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { DeleteVideo } from "./DeleteVideo.ts";
import { makeHttpLibraryBinding } from "./LibraryHttp.ts";

/**
 * Runtime layer for {@link DeleteVideo} over the Stream HTTP API. The host holds
 * the library's API key.
 *
 * @layer
 * @provides Bunny.Stream.DeleteVideo
 * @product Stream
 */
export const DeleteVideoHttp = Layer.effect(
  DeleteVideo,
  Effect.suspend(() =>
    makeHttpLibraryBinding({
      access: "write",
      bind: (bind, library) => bind`Bunny.Stream.DeleteVideo(${library})`,
      makeClient: (library) => (videoId: string) => library.call(stream.deleteVideo, { videoId }),
    }),
  ),
);
