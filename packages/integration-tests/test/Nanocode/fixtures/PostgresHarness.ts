import { strict as assert } from "node:assert";
import * as AI from "@alchemy.run/ai";
import { InstanceDatabase } from "@alchemy.run/effect-cluster/Host";
import { Harness, harness, nativeModel } from "@alchemy.run/nanocode";
import { EntityStorage } from "@alchemy.run/nanocode/EffectCluster";
import { PostgresStorage } from "@alchemy.run/nanocode/Postgres";
import { Storage } from "@alchemy.run/nanocode/Runtime";
import * as PgClient from "@effect/sql-pg/PgClient";
import { RuntimeContext } from "alchemy/RuntimeContext";
import { sha256 } from "alchemy/Util/sha256";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import { databaseUrl as url } from "./databaseUrl.ts";
import model from "./ModelWorker.ts";

const schema = process.argv[2]!;
class Direct extends AI.Model<Direct>()("direct") {}
const live = (storage: Layer.Layer<Storage, AI.HarnessError> = PostgresStorage(url, { schema })) =>
  Layer.mergeAll(
    harness({}),
    RuntimeContext.phantom,
    nativeModel(Direct, {
      provider: "claude",
      model: "claude-haiku-5-5",
      claude_orchestration: "direct",
      dispatch: async () => model.fetch(),
    }),
  ).pipe(Layer.provide(storage));
const session = Effect.map(Harness({ models: [Direct] }), (h) => h.session("work"));

await Effect.runPromise(
  Effect.gen(function* () {
    const previous = yield* session;
    assert.equal((yield* previous.prompt("one", { requestId: "one" })).text, "split-ok");
    assert.ok("snapshot" in (yield* previous.snapshot));
    assert.deepEqual(yield* previous.snapshot, { snapshot: false });
    const replay = yield* previous.events().pipe(Stream.take(3), Stream.runCollect);
    assert.deepEqual(
      Array.from(replay, (event) => event.type),
      ["status", "item", "item"],
    );
    yield* Effect.gen(function* () {
      const next = yield* session;
      assert.equal((yield* next.history()).items.length, 2);
      assert.equal((yield* next.prompt("two")).text, "split-ok");
      // PostgreSQL keeps how a turn ended, so a retry is answered, not run again.
      assert.equal((yield* next.prompt("one", { requestId: "one" })).text, "split-ok");
      assert.match((yield* Effect.flip(previous.delete)).message, /Stale Nanocode harness writer/);
      assert.equal((yield* next.history()).items.length, 4);
      yield* next.delete;
      assert.equal(yield* next.exists, false);
    }).pipe(Effect.provide(live()));
  }).pipe(Effect.provide(live())),
);

await Effect.runPromise(
  Effect.gen(function* () {
    const sql = yield* PgClient.PgClient;
    const prefixA = (yield* sha256(schema + "a")) + ":";
    const prefixB = (yield* sha256(schema + "b")) + ":";
    const entity = (object: string) =>
      live(
        EntityStorage.pipe(
          Layer.provide(
            Layer.succeed(InstanceDatabase, { kind: "postgres", sql, object: schema + object }),
          ),
          Layer.fresh,
        ),
      );
    yield* Effect.gen(function* () {
      const a = yield* session;
      assert.equal((yield* a.prompt("remember")).text, "split-ok");
      yield* Effect.gen(function* () {
        const b = yield* session;
        assert.equal(yield* b.exists, false);
        assert.equal((yield* b.prompt("other")).text, "split-ok");
        const shared = yield* sql.unsafe(
          "SELECT count(DISTINCT session)::integer FROM alchemy_nc_history WHERE session LIKE $1 OR session LIKE $2",
          [prefixA + "%", prefixB + "%"],
        ).values;
        assert.equal(shared[0]?.[0], 2);
        yield* b.delete;
      }).pipe(Effect.provide(entity("b")));
      assert.equal((yield* a.history()).items.length, 2);
    }).pipe(Effect.provide(entity("a")));
    yield* Effect.gen(function* () {
      const resumed = yield* session;
      assert.equal((yield* resumed.history()).items.length, 2);
      yield* resumed.delete;
    }).pipe(Effect.provide(entity("a")));
    for (const [table, column] of [
      ["alchemy_nc_history", "session"],
      ["alchemy_nc_turns", "session"],
      ["alchemy_nc_inbox", "session"],
      ["alchemy_nc_media", "session"],
      ["alchemy_nc_calls", "session"],
      ["alchemy_nanocode", "key"],
    ]) {
      const leftovers = yield* sql.unsafe(
        "SELECT 1 FROM " + table + " WHERE " + column + " LIKE $1 OR " + column + " LIKE $2",
        [prefixA + "%", prefixB + "%"],
      ).values;
      assert.equal(leftovers.length, 0, table);
    }
    // Every session is deleted, so Nanocode's own log holds nothing but shared templates.
    for (const table of ["mws_log_owner", "mws_log", "mws_log_base", "mws_log_chunk"])
      assert.deepEqual(yield* sql.unsafe("SELECT 1 FROM " + table).values, [], table);
    assert.deepEqual(
      yield* sql.unsafe("SELECT 1 FROM mws_log_template WHERE length(digest) <> 32").values,
      [],
    );
  }).pipe(
    Effect.provide(
      PgClient.layer({
        url: Redacted.make(url),
        startupParameters: { search_path: schema },
      }),
    ),
  ),
);
