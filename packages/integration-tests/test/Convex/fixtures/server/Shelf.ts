import * as Convex from "@alchemy.run/convex/Server";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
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
    const ctx = yield* Convex.QueryCtx;
    const { componentPath } = yield* Effect.promise(() => ctx.meta.getFunctionMetadata());
    const rows = yield* Headlines.query().collect;
    return rows.map((row) => componentPath + ": " + row.headline);
  }),
);

export class Items extends Convex.HttpAction<Items>()({
  method: "GET",
  path: "/items",
  success: Schema.Struct({ label: Schema.String, items: Schema.Array(Schema.String) }),
}) {}
const ItemsLive = Layer.succeed(Items, () =>
  Effect.gen(function* () {
    const label = yield* Config.String("LABEL");
    const ctx = yield* Convex.ActionCtx;
    const items = yield* Effect.promise(() => ctx.runQuery(Convex.reference(List), {}));
    return { label, items };
  }).pipe(Effect.orDie),
);

export const Shelf = Convex.Component("shelf", {
  schema: [Headlines],
  functions: [Save, List],
  http: [Items],
});
export default Shelf.make({ main: import.meta.url }, Layer.mergeAll(SaveLive, ListLive, ItemsLive));
