import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Surrealdb from "@alchemy.run/surrealdb";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import Api from "./src/Api.ts";
import { Notes } from "./src/Db.ts";

export default Alchemy.Stack(
  "CloudflareSurrealdbExample",
  {
    providers: Layer.mergeAll(Cloudflare.providers(), Surrealdb.providers()),
    state: Alchemy.localState(),
  },
  Effect.gen(function* () {
    const notes = yield* Notes;
    const api = yield* Api;
    return { url: api.url.as<string>(), database: notes.name };
  }),
);
