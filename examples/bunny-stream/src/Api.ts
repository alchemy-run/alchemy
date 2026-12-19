// An Effect Edge Script that lists a Stream library's videos and collections.
import * as Bunny from "@alchemy.run/bunny";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Stream from "effect/Stream";

export const Videos = Bunny.Stream.VideoLibrary("Videos", {});

/** A collection groups videos of the library. */
export const Featured = Effect.gen(function* () {
  const library = yield* Videos;
  return yield* Bunny.Stream.Collection("Featured", { libraryId: library.libraryId });
});

// The script is served through a pull zone: nothing it answers is cached.
const headers = { "cache-control": "no-store" };

export default class Api extends Bunny.Scripting.EdgeScript<Api>()(
  "Api",
  { main: import.meta.url },
  Effect.gen(function* () {
    // Construction: binds the library's read-only key into the script as a secret.
    const library = yield* Videos;
    const videos = yield* Bunny.Stream.ReadLibrary(library);

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.url, "http://script");
        switch (url.pathname) {
          case "/videos": {
            // `?collection=<id>` keeps the videos of one collection.
            const collection = url.searchParams.get("collection") ?? undefined;
            const all = yield* Stream.runCollect(
              videos.listVideos({ collection, orderBy: "date" }),
            );
            return yield* HttpServerResponse.json(
              [...all].map((video) => ({ guid: video.guid, title: video.title })),
              { headers },
            );
          }
          case "/collections": {
            const all = yield* Stream.runCollect(videos.listCollections());
            return yield* HttpServerResponse.json(
              [...all].map((collection) => ({ guid: collection.guid, name: collection.name })),
              { headers },
            );
          }
          default:
            return HttpServerResponse.text("GET /videos or /collections", { headers });
        }
      }).pipe(Effect.orDie),
    };
  }).pipe(Effect.provide(Bunny.Stream.ReadLibraryHttp)),
) {}
