import * as Workerd from "@alchemy.run/workerd";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { Default } from "./cluster.ts";
import { App, Jobs, Sessions, Uploads } from "./resources.ts";

/**
 * One Worker that uses every storage and messaging binding:
 *
 * - `PUT /files/<key>` stores the body in R2, records it in D1, and queues a job
 * - `GET /files/<key>` reads it back from R2
 * - `GET /files` lists what D1 recorded
 * - `GET /jobs/<key>` says whether the queue's consumer handled the job
 * - `GET /swept` says when the cron last ran
 */
export default class Api extends Workerd.Worker<Api>()(
  "Api",
  { main: import.meta.url },
  Effect.gen(function* () {
    const sessions = yield* Workerd.KV.ReadWriteNamespace(Sessions);
    const uploads = yield* Workerd.R2.ReadWriteBucket(Uploads);
    const db = yield* Workerd.D1.QueryDatabase(App);
    const jobs = yield* Workerd.Queues.WriteQueue(Jobs);

    // The queue's consumer: this Worker handles what it sends.
    yield* Workerd.Queues.consumeQueueMessages<{ key: string }>(yield* Jobs, (messages) =>
      Stream.runForEach(messages, (message) => sessions.put(`job:${message.body.key}`, "done")),
    );

    // Every minute, on one node of the pool.
    yield* Workerd.cron("* * * * *", (controller) =>
      sessions.put("swept", String(controller.scheduledTime)).pipe(Effect.orDie),
    );

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.url, "http://api");
        const [, resource, key] = url.pathname.split("/");
        if (resource === "swept") {
          return yield* HttpServerResponse.json({ at: yield* sessions.get("swept") });
        }
        if (resource === "jobs" && key) {
          return yield* HttpServerResponse.json({ state: yield* sessions.get(`job:${key}`) });
        }
        if (resource !== "files") return HttpServerResponse.text("Not found", { status: 404 });
        yield* db.exec("CREATE TABLE IF NOT EXISTS files (key TEXT PRIMARY KEY, size INTEGER)");
        if (!key) {
          const rows = yield* db.prepare("SELECT key, size FROM files ORDER BY key").all();
          return yield* HttpServerResponse.json(rows.results);
        }
        if (request.method === "PUT") {
          const body = yield* request.text;
          yield* uploads.put(key, body);
          yield* db
            .prepare("INSERT OR REPLACE INTO files (key, size) VALUES (?, ?)")
            .bind(key, body.length)
            .run();
          yield* jobs.send({ key });
          return yield* HttpServerResponse.json({ key, size: body.length });
        }
        const object = yield* uploads.get(key);
        return object === null
          ? HttpServerResponse.text("Not found", { status: 404 })
          : HttpServerResponse.text(yield* object.text());
      }).pipe(Effect.orDie),
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Workerd.KV.ReadWriteNamespaceBinding,
        Workerd.R2.ReadWriteBucketBinding,
        Workerd.D1.QueryDatabaseBinding,
        Workerd.Queues.WriteQueueBinding,
        Workerd.Queues.EventSourceLive,
        Workerd.CronEventSourceLive,
        Default,
      ),
    ),
  ),
) {}
