import * as Workerd from "@alchemy.run/workerd";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import Counter from "../counter.ts";
import { Default } from "./cluster.ts";

export const Files = Workerd.R2.Bucket("AwsFiles");

/** A Worker with a Durable Object class and an R2 bucket, on ECS tasks. */
export default class AwsApi extends Workerd.Worker<AwsApi>()(
  "AwsApi",
  { main: import.meta.url, port: 8080 },
  Effect.gen(function* () {
    const counters = yield* Counter;
    const files = yield* Workerd.R2.ReadWriteBucket(Files);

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
            yield* files.put(name, url.searchParams.get("value") ?? "");
            return yield* HttpServerResponse.json({ ok: true });
          case "r2-get": {
            const object = yield* files.get(name);
            return yield* HttpServerResponse.json({
              value: object === null ? null : yield* object.text(),
            });
          }
          default:
            return HttpServerResponse.text("ok");
        }
      }).pipe(Effect.orDie),
    };
  }).pipe(Effect.provide(Layer.mergeAll(Default, Workerd.R2.ReadWriteBucketBinding))),
) {}
