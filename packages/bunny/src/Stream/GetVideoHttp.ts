import * as stream from "@distilled.cloud/bunny/stream";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { GetVideo } from "./GetVideo.ts";
import { makeHttpLibraryBinding } from "./LibraryHttp.ts";

/**
 * Runtime layer for {@link GetVideo} over the Stream HTTP API. The host holds
 * the library's read-only API key.
 *
 * @layer
 * @provides Bunny.Stream.GetVideo
 * @product Stream
 */
export const GetVideoHttp = Layer.effect(
  GetVideo,
  Effect.suspend(() =>
    makeHttpLibraryBinding({
      access: "read",
      bind: (bind, library) => bind`Bunny.Stream.GetVideo(${library})`,
      makeClient: (library) => (videoId: string) => library.call(stream.getVideo, { videoId }),
    }),
  ),
);
