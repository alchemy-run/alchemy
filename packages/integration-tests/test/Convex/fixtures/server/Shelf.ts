import * as Convex from "@alchemy.run/convex/Server";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { Headline, Headlines } from "./headlines.ts";

export class Save extends Convex.Mutation<Save>()("items:save", {
  args: Headline,
}) {}

export class List extends Convex.Query<List>()("items:list", {
  args: Schema.Struct({}),
  returns: Schema.Array(Schema.String),
}) {}

const SaveLive = Layer.succeed(
  Save,
  Effect.fn(function* (entry) {
    yield* Headlines.insert(entry);
  }),
);
const ListLive = Layer.succeed(
  List,
  Effect.fn(function* () {
    return (yield* Headlines.query().collect).map((row) => row.headline);
  }),
);

export const http = Convex.http(
  { main: import.meta.url },
  HttpRouter.add(
    "GET",
    "/items",
    Effect.gen(function* () {
      const label = yield* Config.String("LABEL");
      return yield* HttpServerResponse.json({ label, items: yield* Convex.run(List, {}) });
    }),
  ),
);

export const Shelf = Convex.Component("shelf", {
  schema: [Headlines],
  functions: [Save, List],
  http,
});
export default Shelf.make({ main: import.meta.url }, Layer.mergeAll(SaveLive, ListLive));
