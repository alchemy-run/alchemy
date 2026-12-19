import * as Workerd from "@alchemy.run/workerd";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import { hostRoutes } from "../host-routes.ts";
import Notes from "../notes.ts";
import { Default } from "./cluster.ts";

export const Files = Workerd.R2.Bucket("CloudRunFiles");

/**
 * A Worker with a Durable Object class and an R2 bucket, on a Cloud Run
 * worker pool. It also says which instance answered, and upgrades a
 * WebSocket, since both go through the pool's front.
 */
export default class CloudRunApi extends Workerd.Worker<CloudRunApi>()(
  "CloudRunApi",
  { main: import.meta.url },
  Effect.gen(function* () {
    const routes = yield* hostRoutes(Files);
    const notes = yield* Notes;
    // One per isolate: each instance of the pool answers with its own.
    let node: string | undefined;

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const [, route, name = "default"] = new URL(request.url, "http://api").pathname.split("/");
        if (route === "node") {
          node ??= crypto.randomUUID();
          return yield* HttpServerResponse.json({ node });
        }
        if (route === "socket") return yield* notes.getByName(name).fetch(request);
        return yield* routes.fetch;
      }).pipe(Effect.orDie),
    };
  }).pipe(Effect.provide(Layer.mergeAll(Default, Workerd.R2.ReadWriteBucketBinding))),
) {}
