import * as Workerd from "@alchemy.run/workerd";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import Counter from "./counter.ts";

/**
 * What every host's suite drives: a Durable Object class the pool's nodes
 * share, and an R2 bucket, whose objects are objects of the cluster's bucket.
 */
export const hostRoutes = (files: Effect.Effect<Workerd.R2.Bucket, never, Workerd.Providers>) =>
  Effect.gen(function* () {
    const counters = yield* Counter;
    const bucket = yield* Workerd.R2.ReadWriteBucket(yield* files);

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.url, "http://api");
        const [, route, name = "default"] = url.pathname.split("/");
        switch (route) {
          case "increment":
            return yield* HttpServerResponse.json({
              count: yield* counters.getByName(name).increment(),
            });
          case "r2-put":
            yield* bucket.put(name, url.searchParams.get("value") ?? "");
            return yield* HttpServerResponse.json({ ok: true });
          case "r2-get": {
            const object = yield* bucket.get(name);
            return yield* HttpServerResponse.json({
              value: object === null ? null : yield* object.text(),
            });
          }
          default:
            return HttpServerResponse.text("ok");
        }
      }).pipe(Effect.orDie),
    };
  });
