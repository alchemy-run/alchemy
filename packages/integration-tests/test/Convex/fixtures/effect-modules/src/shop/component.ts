// A component with a table, routes, a variable and two components of its own.
import * as Convex from "@alchemy.run/convex/Server";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { Counter } from "../hits.ts";
import { Seal, Vault } from "./vault.ts";

const here = { main: import.meta.url };

const Orders = Convex.Table("orders", Schema.Struct({ item: Schema.String }));

export class Order extends Convex.Mutation<Order>()("orders:order", {
  args: Schema.Struct({ item: Schema.String }),
  returns: Schema.Number,
}) {}

export class ListOrders extends Convex.Query<ListOrders>()("orders:list", {
  args: Schema.Struct({}),
  returns: Schema.Array(Schema.String),
}) {}

const OrdersLive = Layer.mergeAll(
  Layer.effect(
    Order,
    Effect.gen(function* () {
      const name = yield* Config.String("SHOP_NAME");
      return Effect.fn(function* ({ item }) {
        const sealed = yield* Vault.run(Seal, { text: `${name}: ${item}` });
        yield* Orders.insert({ item: sealed });
        yield* Convex.callMutation(Counter.api.public.add, { name: "orders", count: 1 });
        return yield* Convex.callQuery(Counter.api.public.count, { name: "orders" });
      });
    }),
  ),
  Layer.succeed(
    ListOrders,
    Effect.fn(function* () {
      return (yield* Orders.query().collect).map(({ item }) => item);
    }),
  ),
);

export const order = Convex.serve(Order, here, OrdersLive);
export const list = Convex.serve(ListOrders, here, OrdersLive);

const Routes = Layer.mergeAll(
  HttpRouter.add(
    "GET",
    "/orders",
    Effect.gen(function* () {
      // Read at the request, so `env` of the component names it.
      const motto = yield* Config.String("MOTTO");
      return yield* HttpServerResponse.json({ motto, orders: yield* Convex.run(ListOrders, {}) });
    }),
  ),
  HttpRouter.add(
    "POST",
    "/orders/:item",
    Effect.gen(function* () {
      const { item } = yield* HttpRouter.params;
      const request = yield* HttpServerRequest;
      const size = new URL(request.url, "http://shop").searchParams.get("size");
      return HttpServerResponse.text(`${item}, ${size}, ${yield* request.text}`);
    }),
  ),
);

export const ShopHttp = Convex.http(here, Routes);

export const Shop = Convex.Component("shop", {
  functions: [order, list],
  schema: [Orders],
  http: ShopHttp,
  components: [Vault, Counter],
}).mount({ httpPrefix: "/shop", env: { MOTTO: "SHOP_MOTTO" } });
