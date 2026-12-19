import * as Cloudflare from "@alchemy.run/cloudflare";
import type { ScheduledController } from "@cloudflare/workers-types";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

/** Records each `scheduledTime` the shape's `scheduled` handler sees. */
export class ShapeCronCounter extends Cloudflare.DurableObject<ShapeCronCounter>()(
  "ShapeCronCounter",
  Effect.gen(function* () {
    const state = yield* Cloudflare.DurableObjectState;
    return Effect.gen(function* () {
      let times = (yield* state.storage.get<number[]>("times")) ?? [];
      return {
        record: Effect.fn(function* (time: number) {
          times = [...times, time];
          yield* state.storage.put("times", times);
        }),
        snapshot: () => Effect.succeed({ times }),
        reset: Effect.fn(function* () {
          times = [];
          yield* state.storage.put("times", times);
        }),
      };
    });
  }),
) {}

type ShapeCronWorkerShape = {
  greet: (name: string) => Effect.Effect<string>;
  scheduled: (controller: ScheduledController) => Effect.Effect<void, never, RuntimeContext>;
};

/**
 * Returns `scheduled` next to `fetch` and attaches its schedule with the
 * `crons` prop, without `Cloudflare.Workers.cron()` (#414). It binds itself
 * so `GET /rpc` shows `greet` is an RPC method and `scheduled` is not.
 */
export class ShapeCronWorker extends Cloudflare.Worker<ShapeCronWorker, ShapeCronWorkerShape>()(
  "ShapeCronWorker",
) {}

export default ShapeCronWorker.make(
  { main: import.meta.url, crons: ["* * * * *"] },
  Effect.gen(function* () {
    const counters = yield* ShapeCronCounter;
    const self = yield* Cloudflare.Workers.bindWorker(ShapeCronWorker);

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.url, "http://x");

        if (request.method === "GET" && url.pathname === "/times") {
          return yield* HttpServerResponse.json(yield* counters.getByName("default").snapshot());
        }
        if (request.method === "POST" && url.pathname === "/reset") {
          yield* counters.getByName("default").reset();
          return yield* HttpServerResponse.json({ ok: true });
        }
        if (request.method === "GET" && url.pathname === "/rpc") {
          return yield* HttpServerResponse.json({
            greeting: yield* self.greet("cron"),
            scheduled: typeof Reflect.get(self, "scheduled"),
          });
        }
        return HttpServerResponse.text("Not Found", { status: 404 });
      }),
      greet: (name: string) => Effect.succeed(`hello ${name}`),
      scheduled: (controller: ScheduledController) =>
        counters.getByName("default").record(controller.scheduledTime),
    };
  }),
);
