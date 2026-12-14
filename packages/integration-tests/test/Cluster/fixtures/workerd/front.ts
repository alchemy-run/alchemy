/** The workerd suite's front: a Worker on the same nodes, calling everything through the gateway. */
import * as Workerd from "@alchemy.run/workerd";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { frontApp } from "../app.ts";
import { Nodes } from "./cluster.ts";
import Generation from "./generation.ts";

export default class Front extends Workerd.Worker<Front>()(
  "ClusterWorkerdFront",
  { main: import.meta.url },
  // The cluster's classes need Cluster.providers(), which the Stack provides.
  Effect.gen(function* () {
    const app = yield* frontApp();
    // Declared inline: yielding it also deploys it.
    const generations = yield* Generation;
    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const [, route, id = "x"] = new URL(request.url, "http://front").pathname.split("/");
        if (route === "generation") {
          const generation = yield* generations.getByName(id);
          return yield* HttpServerResponse.json({ value: yield* generation.Get() });
        }
        return yield* app.fetch;
      }).pipe(
        // A failed call answers with its cause, which the tests print.
        Effect.catchCause((cause) =>
          Effect.succeed(HttpServerResponse.text(Cause.pretty(cause), { status: 500 })),
        ),
      ),
    };
  }).pipe(Effect.provide(Nodes)) as unknown as Effect.Effect<Workerd.WorkerShape, never, never>,
) {}
