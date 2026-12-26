import * as Cloudflare from "@alchemy.run/cloudflare";
import type { InferEnv } from "@alchemy.run/cloudflare/Workers";
import type { ScheduledController } from "@cloudflare/workers-types";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

class ShapeWorker extends Cloudflare.Worker<ShapeWorker>()(
  "ShapeWorker",
  { main: import.meta.url, crons: ["0 * * * *"] },
  Effect.gen(function* () {
    return {
      fetch: Effect.succeed(HttpServerResponse.text("ok")),
      scheduled: (controller: ScheduledController) =>
        Effect.log(`cron at ${controller.scheduledTime}`),
      greet: (name: string) => Effect.succeed(`hello ${name}`),
    };
  }),
) {}

// Event handlers are not RPC methods on a Worker's `bindWorker` client.
export const _bindWorker = Effect.gen(function* () {
  const worker = yield* Cloudflare.Workers.bindWorker(ShapeWorker);
  const greeting: string = yield* worker.greet("sam");
  // @ts-expect-error `scheduled` handles Cron Triggers; it is not an RPC method.
  worker.scheduled;
  return greeting;
});

// A named entrypoint handles no events, so a method named like a handler is
// still RPC there.
declare const target: Cloudflare.Worker;
export const _namedEntrypoint = Effect.gen(function* () {
  const admin = yield* Cloudflare.Workers.bindWorker<{
    email: (to: string) => Effect.Effect<string>;
  }>(target, { entrypoint: "Admin" });
  const sent: string = yield* admin.email("sam");
  return sent;
});

// On `env`, `scheduled` is the native service binding's own method, which
// runs the handler; the shape's `greet` is RPC.
declare const env: InferEnv<{ SHAPE: ShapeWorker }>;
export const _wire = env.SHAPE.greet("sam");
