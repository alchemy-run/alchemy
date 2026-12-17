// The app's side of the shop component.
import * as Convex from "@alchemy.run/convex/Server";
import { internalQueryGeneric, queryGeneric } from "convex/server";
import { v } from "convex/values";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { ListOrders, Order, Shop } from "./component.ts";

class Buy extends Convex.Mutation<Buy>()("shop/till:buy", {
  args: Schema.Struct({ item: Schema.String }),
  returns: Schema.Number,
}) {}

class Receipts extends Convex.Query<Receipts>()("shop/till:receipts", {
  args: Schema.Struct({}),
  returns: Schema.Array(Schema.String),
}) {}

const TillLive = Layer.mergeAll(
  Layer.succeed(
    Buy,
    Effect.fn(function* ({ item }) {
      return yield* Shop.run(Order, { item });
    }),
  ),
  Layer.succeed(
    Receipts,
    Effect.fn(function* () {
      return yield* Shop.run(ListOrders, {});
    }),
  ),
);

const here = { main: import.meta.url };
export const buy = Convex.serve(Buy, TillLive, here);
export const receipts = Convex.serve(Receipts, TillLive, here);
/** Ordinary Convex functions, which the typed `api` also covers. */
export const echo = queryGeneric({ args: { text: v.string() }, handler: (_, { text }) => text });
export const hidden = internalQueryGeneric({ args: {}, handler: () => "hidden" });

export const tillFunctions = [
  buy,
  receipts,
  Convex.serve("plain:echo", echo, here),
  Convex.serve("plain:hidden", hidden, here),
] as const;
