import * as Bunny from "@alchemy.run/bunny";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import Api, { Featured, Videos } from "./src/Api.ts";

export default Alchemy.Stack(
  "BunnyStreamExample",
  { providers: Bunny.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const library = yield* Videos;
    const featured = yield* Featured;
    const api = yield* Api;

    return {
      url: api.url.as<string>(),
      libraryId: library.libraryId,
      // The library's own key: upload videos with it.
      apiKey: library.apiKey,
      collectionId: featured.collectionId,
      collectionName: featured.name,
    };
  }),
);
