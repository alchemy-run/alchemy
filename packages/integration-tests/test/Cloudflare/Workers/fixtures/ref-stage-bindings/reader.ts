import * as Cloudflare from "@alchemy.run/cloudflare";
import { Stack } from "alchemy/Stack";
import * as Effect from "effect/Effect";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import { Cache, Content, Database, liveStage, StageApi } from "./resources.ts";

/**
 * Binds each resource of its own stage and, through a ref with the same
 * logical id, that of the live stage. It writes a different value through each
 * client and reads both back.
 */
export default class Reader extends Cloudflare.Worker<Reader>()(
  "Reader",
  { main: import.meta.url, build: { output: { sourcemap: false } } },
  Effect.gen(function* () {
    const { stage } = yield* Stack;
    const live = { stage: liveStage(stage) };

    const content = yield* Cloudflare.R2.ReadWriteBucket(yield* Content);
    const liveContent = yield* Cloudflare.R2.ReadWriteBucket(
      yield* Cloudflare.R2.Bucket.ref("Content", live),
    );
    const cache = yield* Cloudflare.KV.ReadWriteNamespace(yield* Cache);
    const liveCache = yield* Cloudflare.KV.ReadWriteNamespace(
      yield* Cloudflare.KV.Namespace.ref("Cache", live),
    );
    const database = yield* Cloudflare.D1.QueryDatabase(yield* Database);
    const liveDatabase = yield* Cloudflare.D1.QueryDatabase(
      yield* Cloudflare.D1.Database.ref("Database", live),
    );
    const liveApi = yield* Cloudflare.Worker.ref(StageApi, live);
    const api = yield* Cloudflare.Workers.bindWorker(StageApi);
    const liveApiRpc = yield* Cloudflare.Workers.bindWorker(liveApi);
    const fetchApi = yield* Cloudflare.Workers.Fetch(yield* StageApi);
    const fetchLiveApi = yield* Cloudflare.Workers.Fetch(liveApi);

    const r2 = Effect.gen(function* () {
      yield* content.put("key", "own");
      yield* liveContent.put("key", "live");
      const own = yield* content.get("key");
      const other = yield* liveContent.get("key");
      return [own ? yield* own.text() : null, other ? yield* other.text() : null];
    });

    // Distinct keys, because KV reads lag writes: each namespace must hold
    // only the key written to it.
    const kv = Effect.gen(function* () {
      yield* cache.put("own", "1");
      yield* liveCache.put("live", "1");
      return [
        (yield* cache.list()).keys.map((key) => key.name),
        (yield* liveCache.list()).keys.map((key) => key.name),
      ];
    });

    const d1 = Effect.gen(function* () {
      for (const [db, value] of [
        [database, "own"],
        [liveDatabase, "live"],
      ] as const) {
        yield* db.exec("CREATE TABLE IF NOT EXISTS t (v TEXT PRIMARY KEY)");
        yield* db.prepare("INSERT OR IGNORE INTO t (v) VALUES (?)").bind(value).run();
      }
      const read = (db: typeof database) =>
        db
          .prepare("SELECT v FROM t ORDER BY v")
          .all<{ v: string }>()
          .pipe(Effect.map(({ results }) => results.map((row) => row.v)));
      return [yield* read(database), yield* read(liveDatabase)];
    });

    const stageOf = (fetch: typeof fetchApi) =>
      fetch(HttpClientRequest.get("https://api/")).pipe(
        Effect.flatMap((response) => response.json),
        Effect.map((body) => (body as { stage: string }).stage),
      );

    return {
      fetch: Effect.gen(function* () {
        return yield* HttpServerResponse.json({
          r2: yield* r2,
          kv: yield* kv,
          d1: yield* d1,
          rpc: [yield* api.stage(), yield* liveApiRpc.stage()],
          fetch: [yield* stageOf(fetchApi), yield* stageOf(fetchLiveApi)],
        });
      }).pipe(Effect.orDie),
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Cloudflare.R2.ReadWriteBucketBinding,
        Cloudflare.KV.ReadWriteNamespaceBinding,
        Cloudflare.D1.QueryDatabaseBinding,
        Cloudflare.Workers.FetchBinding,
      ),
    ),
  ),
) {}
