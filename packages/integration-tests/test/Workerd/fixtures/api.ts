import * as Workerd from "@alchemy.run/workerd";
import * as Effect from "effect/Effect";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import { Backend } from "./backend.ts";
import Counter from "./counter.ts";
import Order from "./order-workflow.ts";
import { DATABASE_HOST, DATABASE_PASSWORD, Default } from "./pool.ts";
import { App, Jobs, Sessions, Uploads } from "./resources.ts";

/** One route per behaviour the suite checks. */
export default class Api extends Workerd.Worker<Api>()(
  "Api",
  { main: import.meta.url, env: { GREETING: "hello" } },
  Effect.gen(function* () {
    const counters = yield* Counter;
    const env = yield* Workerd.WorkerEnvironment;
    const sessions = yield* Workerd.KV.ReadWriteNamespace(Sessions);
    const uploads = yield* Workerd.R2.ReadWriteBucket(Uploads);
    const db = yield* Workerd.D1.QueryDatabase(App);
    const jobs = yield* Workerd.Queues.WriteQueue(Jobs);
    const backend = yield* Workerd.bindWorker(Backend);
    const fetchBackend = yield* Workerd.Fetch(yield* Backend);
    const throttle = yield* Workerd.RateLimit("THROTTLE", { simple: { limit: 3, period: 60 } });
    const loader = yield* Workerd.WorkerLoader("LOADER");

    // Each job a batch delivers is recorded where the suite can read it.
    yield* Workerd.Queues.consumeQueueMessages<{ id: string }>(
      yield* Jobs,
      { batchSize: 5, maxWaitTime: "1 second" },
      (messages) =>
        messages.pipe(
          Stream.runForEach((message) => sessions.put(`job:${message.body.id}`, "done")),
        ),
    );

    // Each occurrence leaves the time it ran at.
    yield* Workerd.cron("* * * * *", (controller) =>
      sessions.put("cron:last", String(controller.scheduledTime)).pipe(Effect.orDie),
    );

    const signing = yield* Workerd.SecretKey("SIGNING_KEY", {
      format: "raw",
      algorithm: { name: "HMAC", hash: "SHA-256" },
      usages: ["sign", "verify"],
      // A fixed test key: 32 bytes, base64.
      keyBase64: Redacted.make("AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8="),
    });
    const cache = yield* Workerd.MemoryCache("CACHE", { maxKeys: 100 });
    let computed = 0;
    const events = yield* Workerd.AnalyticsEngine("EVENTS", { sink: "event-sink" });
    const database = yield* Workerd.Hyperdrive("DATABASE", {
      origin: {
        host: DATABASE_HOST,
        database: "postgres",
        user: "postgres",
        password: DATABASE_PASSWORD,
      },
    });
    const orders = yield* Order;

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
          case "order-start": {
            const instance = yield* orders.create({ id: name, params: { orderId: name } });
            return yield* HttpServerResponse.json({ id: instance.id });
          }
          case "order-approve": {
            const instance = yield* orders.get(name);
            yield* instance.sendEvent({ type: "approved", payload: { by: "sam" } });
            return yield* HttpServerResponse.json({ ok: true });
          }
          case "order-status": {
            const instance = yield* orders.get(name);
            return yield* HttpServerResponse.json(yield* instance.status());
          }
          case "sign": {
            const key = yield* signing;
            const signature = yield* Effect.promise(() =>
              crypto.subtle.sign("HMAC", key, new TextEncoder().encode(name)),
            );
            return yield* HttpServerResponse.json({
              signature: Buffer.from(signature).toString("hex"),
              extractable: key.extractable,
            });
          }
          case "cached": {
            const value = yield* cache.read(
              name,
              Effect.sync(() => ({ value: `${name}:${++computed}` })),
            );
            return yield* HttpServerResponse.json({ value });
          }
          case "ae-write":
            yield* events.writeDataPoint({ blobs: [name], doubles: [1], indexes: [name] });
            return yield* HttpServerResponse.json({ ok: true });
          case "hyperdrive": {
            const hyperdrive = yield* database.raw;
            // Postgres answers an SSLRequest with one byte: `N` when it has no TLS.
            const answer = yield* Effect.promise(async () => {
              const socket = hyperdrive.connect();
              const writer = socket.writable.getWriter();
              await writer.write(new Uint8Array([0, 0, 0, 8, 4, 210, 22, 47]));
              const { value } = await socket.readable.getReader().read();
              await socket.close();
              return String.fromCharCode((value as Uint8Array)[0]!);
            });
            const url = new URL(Redacted.value(yield* database.connectionString));
            return yield* HttpServerResponse.json({
              answer,
              user: url.username,
              database: url.pathname.slice(1),
              hasPassword: url.password.length > 0,
            });
          }
          case "count":
            return yield* HttpServerResponse.json({
              count: yield* counters.getByName(name).get(),
            });
          case "env":
            return yield* HttpServerResponse.json({ greeting: env.GREETING });
          case "kv-put":
            yield* sessions.put(name, url.searchParams.get("value") ?? "");
            return yield* HttpServerResponse.json({ ok: true });
          case "kv-get":
            return yield* HttpServerResponse.json({ value: yield* sessions.get(name) });
          case "r2-put": {
            const stored = yield* uploads.put(name, url.searchParams.get("value") ?? "");
            return yield* HttpServerResponse.json({ size: stored?.size ?? 0 });
          }
          case "r2-get": {
            const object = yield* uploads.get(name);
            return yield* HttpServerResponse.json({
              value: object === null ? null : yield* object.text(),
            });
          }
          case "d1-add": {
            yield* db.exec("CREATE TABLE IF NOT EXISTS notes (text TEXT NOT NULL)");
            yield* db.prepare("INSERT INTO notes (text) VALUES (?)").bind(name).run();
            const row = yield* db.prepare("SELECT count(*) AS n FROM notes").first<{ n: number }>();
            return yield* HttpServerResponse.json({ notes: row?.n ?? 0 });
          }
          case "queue-send":
            yield* jobs.send({ id: name });
            return yield* HttpServerResponse.json({ ok: true });
          case "rpc":
            return yield* HttpServerResponse.json({ value: yield* backend.greet(name) });
          case "rpc-fail":
            return yield* HttpServerResponse.json({
              value: yield* backend
                .refuse(name)
                .pipe(
                  Effect.catchTag("Refused", (error) => Effect.succeed(`refused: ${error.reason}`)),
                ),
            });
          case "note":
            return yield* HttpServerResponse.json({
              notes: yield* backend.addNote(name, url.searchParams.get("text") ?? ""),
            });
          case "fetch": {
            const response = yield* fetchBackend(HttpClientRequest.get(`http://backend/${name}`));
            return yield* HttpServerResponse.json({ value: yield* response.text });
          }
          case "limit": {
            const outcome = yield* throttle.limit({ key: name });
            return yield* HttpServerResponse.json({ success: outcome.success });
          }
          case "load": {
            const worker = yield* loader.load({
              compatibilityDate: "2026-01-01",
              mainModule: "main.js",
              modules: {
                "main.js": `export default { fetch: () => new Response("loaded says ${name}") }`,
              },
              globalOutbound: null,
            });
            const response = yield* worker.fetch(HttpClientRequest.get("http://loaded/"));
            return yield* HttpServerResponse.json({ value: yield* response.text });
          }
          default:
            return HttpServerResponse.text("ok");
        }
      }).pipe(
        Effect.catch((error) =>
          HttpServerResponse.json({ error: String(error) }, { status: 500 }).pipe(Effect.orDie),
        ),
      ),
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
        Workerd.FetchBinding,
        Default,
      ),
    ),
  ),
) {}
