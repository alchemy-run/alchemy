import * as stream from "@distilled.cloud/bunny/stream";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { makeHttpLibraryBinding } from "./LibraryHttp.ts";
import { ListVideos } from "./ListVideos.ts";

/**
 * Runtime layer for {@link ListVideos} over the Stream HTTP API. The host holds
 * the library's read-only API key.
 *
 * @layer
 * @provides Bunny.Stream.ListVideos
 * @product Stream
 */
export const ListVideosHttp = Layer.effect(
  ListVideos,
  Effect.suspend(() =>
    makeHttpLibraryBinding({
      access: "read",
      bind: (bind, library) => bind`Bunny.Stream.ListVideos(${library})`,
      makeClient: (library) => (request?: Omit<stream.ListVideosRequest, "libraryId">) =>
        library.items(stream.listVideos.items, request ?? {}),
    }),
  ),
);
