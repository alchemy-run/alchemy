import * as Bunny from "@alchemy.run/bunny";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import Api, { Db } from "./src/Api.ts";

export default Alchemy.Stack(
  "BunnyDatabaseExample",
  { providers: Bunny.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const db = yield* Db;
    const api = yield* Api;

    return {
      url: api.url.as<string>(),
      databaseId: db.databaseId,
      databaseHttpUrl: db.httpUrl,
    };
  }),
);
