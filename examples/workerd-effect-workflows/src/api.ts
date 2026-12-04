import * as Workerd from "@alchemy.run/workerd";
import * as Workflows from "alchemy/Workflows";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import { Default } from "./cluster.ts";
import { Approval, Order, OrderLive } from "./workflows.ts";

/**
 * - `POST /orders/<id>?amount=<n>` starts an order, and answers its execution id
 * - `POST /orders/<id>/approve?executionId=<id>&by=<name>` approves it
 * - `GET /orders/<id>?executionId=<id>` reads its status
 */
export default class Api extends Workerd.Worker<Api>()(
  "Api",
  { main: import.meta.url },
  Effect.gen(function* () {
    const orders = yield* Workflows.RunWorkflow(Order);

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.url, "http://api");
        const [, resource, id, action] = url.pathname.split("/");
        if (resource !== "orders" || !id) {
          return HttpServerResponse.text("Not found", { status: 404 });
        }
        const executionId = url.searchParams.get("executionId") ?? "";
        if (request.method === "POST" && action === "approve") {
          yield* orders.get(executionId).signal(Approval, url.searchParams.get("by") ?? "someone");
          return yield* HttpServerResponse.json({ approved: true });
        }
        if (request.method === "POST") {
          const run = yield* orders.start({ id, amount: Number(url.searchParams.get("amount")) });
          return yield* HttpServerResponse.json({ executionId: run.executionId });
        }
        return yield* HttpServerResponse.json(yield* orders.get(executionId).status);
      }).pipe(Effect.orDie),
    };
  }).pipe(
    Effect.provide(
      OrderLive.pipe(
        Layer.provideMerge(
          Layer.mergeAll(
            // Every run is a Durable Object of this Worker.
            Workerd.Workflows.layerDurableObjectEngine(),
            Workerd.R2.WriteBucketBinding,
          ),
        ),
        Layer.provideMerge(Default),
      ),
    ),
  ),
) {}
