import * as Bunny from "@alchemy.run/bunny";
import * as Cloudflare from "@alchemy.run/cloudflare";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";

export const Bucket = Cloudflare.R2.Bucket("BunnyHostBucket", { forceDestroy: true });
export const Namespace = Cloudflare.KV.Namespace("BunnyHostNamespace");
export const Queue = Cloudflare.Queues.Queue("BunnyHostQueue");

/**
 * A bunny.net Edge Script using Cloudflare `*Http` bindings: a host outside
 * Cloudflare, so each binding grants on the script's created
 * `AccountApiToken`, delivered as edge script secrets. bunny.net issues a
 * script no identity token, so there is no federated path to take. One route
 * per binding, answering `{ ok, result | error }`; the script is served
 * through a pull zone, so every answer is `no-store`.
 */
export default class BunnyHostScript extends Bunny.Scripting.EdgeScript<BunnyHostScript>()(
  "BunnyHostScript",
  { main: import.meta.url },
  Effect.gen(function* () {
    const r2 = yield* Cloudflare.R2.ReadWriteBucket(Bucket);
    const kv = yield* Cloudflare.KV.ReadWriteNamespace(Namespace);
    const queue = yield* Cloudflare.Queues.WriteQueue(Queue);

    const json = (body: unknown, status = 200) =>
      HttpServerResponse.json(body, { status, headers: { "cache-control": "no-store" } });

    const respond = (effect: Effect.Effect<unknown, unknown, RuntimeContext>) =>
      effect.pipe(
        Effect.flatMap((result) => json({ ok: true, result })),
        Effect.catchCause((cause) => json({ ok: false, error: Cause.pretty(cause) }, 500)),
      );

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.url, "http://script");
        const key = url.searchParams.get("key") ?? "bunny-host";
        const value = url.searchParams.get("value") ?? "from-bunny";
        switch (url.pathname) {
          case "/r2":
            return yield* respond(
              Effect.gen(function* () {
                yield* r2.put(key, value);
                const object = yield* r2.get(key);
                return object ? yield* object.text() : null;
              }),
            );
          case "/kv":
            return yield* respond(
              Effect.gen(function* () {
                yield* kv.put(key, value);
                return yield* kv.get(key);
              }),
            );
          case "/queue":
            return yield* respond(Effect.as(queue.send({ key }), "sent"));
          default:
            return yield* json({ ok: true, result: "ready" });
        }
      }),
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Cloudflare.R2.ReadWriteBucketHttp,
        Cloudflare.KV.ReadWriteNamespaceHttp,
        Cloudflare.Queues.WriteQueueHttp,
      ),
    ),
  ),
) {}
