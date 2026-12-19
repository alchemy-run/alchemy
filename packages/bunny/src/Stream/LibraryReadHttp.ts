import * as stream from "@distilled.cloud/bunny/stream";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { type BoundLibrary, makeHttpLibraryBinding } from "./LibraryHttp.ts";
import { LibraryRead, type ReadLibraryClient } from "./LibraryRead.ts";

/**
 * Runtime layer for {@link LibraryRead} over the Stream HTTP API. The host
 * holds the library's read-only API key.
 *
 * @layer
 * @provides Bunny.Stream.LibraryRead
 * @product Stream
 */
export const ReadLibraryHttp = Layer.effect(
  LibraryRead,
  Effect.suspend(() =>
    makeHttpLibraryBinding({
      access: "read",
      bind: (bind, library) => bind`Bunny.Stream.ReadLibrary(${library})`,
      makeClient: makeReadLibraryClient,
    }),
  ),
);

/** Build the read-only client over a bound video library. */
export const makeReadLibraryClient = (library: BoundLibrary): ReadLibraryClient => ({
  getVideo: (videoId) => library.call(stream.getVideo, { videoId }),
  listVideos: (options) => library.items(stream.listVideos.items, options ?? {}),
  getVideoPlayData: (videoId, options) =>
    library.call(stream.getVideoPlayData, { ...options, videoId }),
  getVideoHeatmap: (videoId) => library.call(stream.getVideoHeatmap, { videoId }),
  getVideoStatistics: (options) => library.call(stream.getVideoStatistics, options ?? {}),
  getVideoResolutions: (videoId) => library.call(stream.getVideoResolutions, { videoId }),
  // oEmbed is addressed by the video's player URL, not by ids.
  getOEmbed: (videoId, options) =>
    Effect.flatMap(library.libraryId, (libraryId) =>
      stream
        .getOEmbed({
          ...options,
          url: `https://iframe.mediadelivery.net/embed/${libraryId}/${videoId}`,
        })
        .pipe(Effect.provide(library.credentials)),
    ),
  listCollections: (options) => library.items(stream.listCollections.items, options ?? {}),
  getCollection: (collectionId, options) =>
    library.call(stream.getCollection, { ...options, collectionId }),
});
