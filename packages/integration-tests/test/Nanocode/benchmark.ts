import * as AI from "@alchemy.run/ai";
import { harness, Storage } from "@alchemy.run/nanocode";
import { SqliteStorage } from "@alchemy.run/nanocode/Bun";
import * as BunServices from "@effect/platform-bun/BunServices";
import { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { Canned, cannedLive, Notes } from "./fixtures/Notes.ts";

const historyOnly = Bun.argv.includes("--history");
const turns = Number(Bun.argv[2] ?? 100);
if (!Number.isSafeInteger(turns) || turns < 1)
  throw new Error("Specify a positive number of turns");

const benchmark = Effect.gen(function* () {
  const dir = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
  const path = (yield* Path.Path).join(dir, "benchmark.sqlite");
  let driveToFirstTextMs: number | undefined,
    wasmBytes = 0,
    statements = 0;
  const measured = Layer.effect(
    Storage,
    Effect.map(Storage, (storage) => {
      const sql = storage.sql;
      if (Effect.isEffect(sql)) throw new Error("Expected Bun SQLite");
      return {
        ...storage,
        sql: {
          ...sql,
          transaction: (...args: Parameters<typeof sql.transaction>) => {
            statements += args[2].length;
            return sql.transaction(...args);
          },
        },
      };
    }),
  ).pipe(Layer.provide(SqliteStorage(path)));
  const live = Layer.mergeAll(
    harness({
      onMetric(event) {
        if (event.type === "turn") {
          wasmBytes = event.wasmBytes;
          driveToFirstTextMs = event.firstTextMs;
        }
      },
    }),
    AI.DefaultModel(Canned),
    RuntimeContext.phantom,
  ).pipe(Layer.provideMerge(Layer.mergeAll(measured, cannedLive(Effect.void))));
  const page = Effect.gen(function* () {
    const session = (yield* Notes).get("benchmark");
    const start = performance.now(),
      before = statements;
    const { items } = yield* session.history({ after: turns * 2 - 2, take: 2 });
    const elapsed = performance.now() - start;
    const [user, reply] = items;
    if (
      items.length !== 2 ||
      user?.item.type !== "user" ||
      user.item.text !== "turn " + turns ||
      reply?.item.type !== "assistant" ||
      reply.item.text !== "Noted." ||
      reply.seq !== turns * 2
    )
      throw new Error("Wrong history page");
    return { ms: elapsed, statements: statements - before };
  });
  const result = yield* Effect.gen(function* () {
    const session = (yield* Notes).get("benchmark");
    const driven = historyOnly ? 1 : turns;
    for (let i = 1; i < driven; i++) {
      const reply = yield* session.prompt("turn " + i, { requestId: "req" + i });
      if (reply.text !== "Noted.") throw new Error("Missing model response");
    }
    const last = performance.now();
    const reply = yield* session.prompt("turn " + driven, { requestId: "req" + driven });
    const lastReplyMs = performance.now() - last;
    if (driveToFirstTextMs === undefined || driveToFirstTextMs > lastReplyMs)
      throw new Error("Missing first text timing");
    if (reply.text !== "Noted.") throw new Error("Missing final response");
    if (historyOnly && turns > 1) {
      const { sql } = yield* Storage;
      if (Effect.isEffect(sql)) throw new Error("Expected Bun SQLite");
      yield* Effect.promise(async () => {
        const [names] = await sql.transaction("store", "inspect", [
          ["SELECT name FROM sqlite_master WHERE type='table' AND name GLOB 'nc_*_history'"],
        ]);
        const table = String(names?.[0]?.[0]);
        if (!/^nc_[a-f0-9]{32}_history$/.test(table)) throw new Error("Missing projection");
        await sql.transaction("store", "seed", [
          [
            `WITH RECURSIVE n(i) AS (VALUES(3) UNION ALL SELECT i+1 FROM n WHERE i<?)
            INSERT INTO ${table} SELECT i, CASE WHEN i%2=1 THEN json_object('type','user','text','turn '||((i+1)/2))
              ELSE (SELECT item FROM ${table} WHERE seq=2) END FROM n`,
            turns * 2,
          ],
          [
            "UPDATE alchemy_nanocode SET value=json_set(value,'$.size',?) WHERE key LIKE 'session:%'",
            turns * 2,
          ],
        ]);
      });
    }
    yield* session.status;
    const samples = yield* Effect.all(Array.from({ length: 5 }, () => page));
    return historyOnly
      ? { syntheticHistoryTurns: turns, samples }
      : { turns, driveToFirstTextMs, lastReplyMs, wasmBytes, samples };
  }).pipe(Effect.provide(live));
  const reopened = yield* page.pipe(Effect.provide(live));
  console.log(JSON.stringify({ ...result, reopened }));
});
await Effect.runPromise(benchmark.pipe(Effect.scoped, Effect.provide(BunServices.layer)));
