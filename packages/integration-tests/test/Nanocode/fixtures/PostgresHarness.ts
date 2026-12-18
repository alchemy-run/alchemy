import { strict as assert } from "node:assert";
import * as AI from "@alchemy.run/ai";
import { InstanceDatabase } from "@alchemy.run/effect-cluster/Host";
import { Harness, harness, nativeModel } from "@alchemy.run/nanocode";
import { EntityStorage } from "@alchemy.run/nanocode/EffectCluster";
import { PostgresStorage } from "@alchemy.run/nanocode/Postgres";
import { Storage } from "@alchemy.run/nanocode/Runtime";
import * as PgClient from "@effect/sql-pg/PgClient";
import { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { SqlClient } from "effect/sql/SqlClient";
import model from "./ModelWorker.ts";

const url = process.env.NANOCODE_POSTGRES_URL!;
const schema = "test_" + crypto.randomUUID().replaceAll("-", "");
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
    assert.equal((yield* previous.prompt("one")).text, "split-ok");
    yield* Effect.gen(function* () {
      const next = yield* session;
      assert.equal((yield* next.history()).items.length, 2);
      assert.equal((yield* next.prompt("two")).text, "split-ok");
      assert.match((yield* Effect.flip(previous.delete)).message, /Stale Nanocode harness writer/);
      assert.equal((yield* next.history()).items.length, 4);
      yield* next.delete;
      assert.equal(yield* next.exists, false);
    }).pipe(Effect.provide(live()));
  }).pipe(Effect.provide(live())),
);

await Effect.runPromise(
  Effect.gen(function* () {
    const sql = yield* SqlClient;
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
        yield* b.delete;
      }).pipe(Effect.provide(entity("b")));
      assert.equal((yield* a.history()).items.length, 2);
    }).pipe(Effect.provide(entity("a")));
    yield* Effect.gen(function* () {
      const resumed = yield* session;
      assert.equal((yield* resumed.history()).items.length, 2);
      yield* resumed.delete;
    }).pipe(Effect.provide(entity("a")));
  }).pipe(Effect.provide(PgClient.layer({ url: Redacted.make(url) }))),
);
