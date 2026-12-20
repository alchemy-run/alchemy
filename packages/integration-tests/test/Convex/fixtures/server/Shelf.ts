import * as Convex from "@alchemy.run/convex/Server";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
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

const Items = HttpApiEndpoint.get("list", "/items", {
  success: Schema.Struct({ label: Schema.String, items: Schema.Array(Schema.String) }),
});
export const ShelfHttp = HttpApi.make("Shelf").add(HttpApiGroup.make("items").add(Items));
const ShelfHttpLive = HttpApiBuilder.group(ShelfHttp, "items", (handlers) =>
  handlers.handle("list", () =>
    Effect.gen(function* () {
      const label = yield* Config.String("LABEL");
      return { label, items: yield* Convex.run(List, {}) };
    }).pipe(Effect.orDie),
  ),
);

export const Shelf = Convex.Component("shelf", {
  schema: [Headlines],
  functions: [Save, List],
  http: ShelfHttp,
});
export default Shelf.make(
  { main: import.meta.url },
  Layer.mergeAll(SaveLive, ListLive, ShelfHttpLive),
);
