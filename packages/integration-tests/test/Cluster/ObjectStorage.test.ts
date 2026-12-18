/**
 * What a Domain event costs the cluster's Postgres on the Effect Cluster
 * object host: SQL statements, rows and bytes for one chat message, counted
 * by Postgres's own `pg_stat_statements` on a database the suite deploys.
 * The model's objects run in this process on the host's own `objectStorage`,
 * so the counts are those of the storage every instance is given.
 */
import { fileURLToPath } from "node:url";
import * as Docker from "@alchemy.run/docker";
import * as Domain from "@alchemy.run/domain";
import * as DurableObjects from "@alchemy.run/domain/DurableObjects";
import {
  migrate,
  type ObjectFenced,
  objectStorage,
  TABLE,
  VERSION_KEY,
} from "@alchemy.run/effect-cluster/ObjectHost";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Core from "@alchemy.run/test/Core";
import { PgClient } from "@effect/sql-pg";
import { optionalEnv } from "alchemy/Util/Env";
import { nodeLoaderArgs } from "alchemy/Util/Node";
import { makeInputGate } from "alchemy/Workers/InputGate";
import type { ListOptions } from "alchemy/Workers/ObjectHost";
import * as Cause from "effect/Cause";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Predicate from "effect/Predicate";
import * as ChildProcess from "effect/process/ChildProcess";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import { SqlClient } from "effect/sql/SqlClient";
import { simHost } from "../Domain/sim-host.ts";

const testOptions = { providers: Docker.providers() };
const { test, beforeAll, afterAll } = Test.make(testOptions);
const stack = Core.scratchStack(testOptions, "ClusterObjectStorage", import.meta.url);

const PASSWORD = "statements";

// ---------------------------------------------------------------- a chat

class MessagePosted extends Domain.Event("MessagePosted", { body: Schema.String }) {}
class PostMessage extends Domain.Command("PostMessage", {
  input: { id: Schema.String, body: Schema.String },
  events: [MessagePosted],
}) {}
class Conversation extends Domain.Aggregate("Conversation", {
  id: Schema.String,
  state: Schema.Struct({ messages: Schema.Int }),
  initial: { messages: 0 },
  commands: [PostMessage],
  keyOf: (command) => command.id,
  decide: { PostMessage: (_, { body }) => [new MessagePosted({ body })] },
  evolve: { MessagePosted: (state) => ({ messages: state.messages + 1 }) },
}) {}

/** The latest message of each conversation. */
class Latest extends Domain.View("Latest", {
  from: [Conversation],
  key: Conversation,
  state: Schema.Struct({ body: Schema.String }),
  initial: { body: "" },
  evolve: { MessagePosted: (_, event) => ({ body: event.body }) },
}) {}

/** How many messages each conversation has. */
class Count extends Domain.View("Count", {
  from: [Conversation],
  key: Conversation,
  state: Schema.Struct({ count: Schema.Int }),
  initial: { count: 0 },
  evolve: { MessagePosted: (state) => ({ count: state.count + 1 }) },
}) {}

class Line extends Domain.Event("Line", { length: Schema.Int }) {}
class Transcript extends Domain.Stream("Transcript", { key: Conversation, entries: [Line] }) {}
class TranscriptWriter extends Domain.Projection("TranscriptWriter", {
  from: [Conversation],
  key: Conversation,
  on: [MessagePosted],
  writes: [Transcript],
}) {}
const TranscriptWriterLive = TranscriptWriter.toLayer(
  Effect.gen(function* () {
    const transcript = yield* Transcript;
    return Effect.fn(function* (batch) {
      for (const input of batch) {
        yield* transcript.append(input, new Line({ length: input.event.body.length }));
      }
    });
  }),
);

class Notify extends Domain.Policy("Notify", { from: Conversation, on: [MessagePosted] }) {}
/** Messages the policy has handled, by conversation. */
const notified = new Map<string, number>();
const NotifyLive = Notify.toLayer(
  Effect.succeed(({ source }: { readonly source: { readonly id: string } }) =>
    Effect.sync(() => void notified.set(source.id, (notified.get(source.id) ?? 0) + 1)),
  ),
);

class Chat extends Domain.Model("Chat", {
  aggregates: [Conversation],
  views: [Latest, Count],
  projections: [TranscriptWriter],
  streams: [Transcript],
  policies: [Notify],
}) {}

// ---------------------------------------------------------------- the database

// The port is one Docker picks, read from the deploy.
let url = "";
const Database = Layer.unwrap(
  Effect.sync(() => PgClient.layer({ url: Redacted.make(url), maxConnections: 4 })),
);

/** The model on the host's storage: every object's rows are in the suite's Postgres. */
const chatOn = (run: string) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const sql = yield* SqlClient;
      const { host } = simHost(
        { rowsRead: 0 },
        { storage: (object, gate) => objectStorage(sql, `${run}/${object}`, gate) },
      );
      return Layer.mergeAll(TranscriptWriterLive, NotifyLive).pipe(
        (handlers) => Chat.layer(handlers),
        Layer.provideMerge(DurableObjects.makePlatform(host, { retention: false })),
        Layer.provideMerge(SecureRandom.layerWebCrypto),
      );
    }),
  );

/** What the database has run and holds, for the objects of one run. */
const measure = (run: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient;
    const [counted] = yield* sql<{
      statements: number;
    }>`SELECT coalesce(sum(calls), 0)::int AS statements FROM pg_stat_statements
       WHERE query NOT LIKE '%pg_stat_statements%'`;
    const [stored] = yield* sql<{ rows: number; bytes: number }>`SELECT count(*)::int AS rows,
        coalesce(sum(octet_length(key) + octet_length(value)), 0)::int AS bytes
      FROM ${sql(TABLE)} WHERE starts_with(object, ${`${run}/`}) AND key <> ${VERSION_KEY}`;
    return { statements: counted!.statements, rows: stored!.rows, bytes: stored!.bytes };
  });

/** What a commit the storage refuses dies with. */
const FENCED: ObjectFenced["_tag"] = "Cluster.ObjectFenced";

const fresh = (name: string) => `storage/${name}-${crypto.randomUUID().slice(0, 8)}`;

/** One instance's storage, as the host gives it to an entity id. */
const storageOf = (object: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient;
    return objectStorage(sql, object, yield* makeInputGate);
  });

/** The statements Postgres runs for `effect`. */
const statements = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient;
    const count = sql<{
      statements: number;
    }>`SELECT coalesce(sum(calls), 0)::int AS statements FROM pg_stat_statements
       WHERE query NOT LIKE '%pg_stat_statements%'`.pipe(Effect.map(([row]) => row!.statements));
    const before = yield* count;
    yield* effect;
    return (yield* count) - before;
  });

/** An object's rows as the database has them, without the storage's own. */
const rowsOf = (object: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient;
    const rows = yield* sql<{ key: string; value: string }>`SELECT key, value FROM ${sql(TABLE)}
      WHERE object = ${object} AND key <> ${VERSION_KEY} ORDER BY key`;
    return Object.fromEntries(rows.map((row) => [row.key, row.value]));
  });

/** Post `count` messages to one conversation, each settled before the next. */
const post = (conversation: string, from: number, count: number) =>
  Effect.gen(function* () {
    const conversations = yield* Conversation;
    const ref = Conversation.ref(conversation);
    for (let n = from; n < from + count; n++) {
      const receipt = yield* conversations.send(
        new PostMessage({ id: conversation, body: `message ${n} `.padEnd(256, "x") }),
      );
      const atLeast = { stream: receipt.stream, version: receipt.version };
      yield* (yield* Latest).get(ref, { atLeast });
      yield* (yield* Count).get(ref, { atLeast });
      yield* (yield* Transcript).peek(ref, { atLeast, timeout: "30 seconds" });
      yield* Effect.sync(() => notified.get(conversation) ?? 0).pipe(
        Effect.repeat({
          schedule: Schedule.spaced("20 millis"),
          until: (handled) => handled > n,
          times: 500,
        }),
      );
    }
    // The objects' queues drain after the reads answer.
    yield* Effect.sleep("1 second");
  });

// Each case counts every statement the database runs: one at a time.
describe.sequential(
  "Domain on Effect Cluster: what an event costs Postgres",
  { tags: ["provider:cluster", "provider:cluster:domain", "provider:docker", "local"] },
  () => {
    beforeAll(
      Effect.gen(function* () {
        if (!process.env.NO_DESTROY) yield* stack.destroy();
        const database = yield* stack.deploy(
          Docker.Container("Postgres", {
            image: "postgres:17-alpine",
            environment: { POSTGRES_PASSWORD: PASSWORD },
            command: [
              "-c",
              "shared_preload_libraries=pg_stat_statements",
              "-c",
              "pg_stat_statements.track=all",
            ],
            ports: [{ external: 0, internal: 5432 }],
            start: true,
          }),
        );
        url = `postgres://postgres:${PASSWORD}@127.0.0.1:${database.ports["5432/tcp"]}/postgres`;
        // The image restarts the server once while it initializes the database.
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient;
          yield* sql`CREATE EXTENSION IF NOT EXISTS pg_stat_statements`;
          yield* migrate(sql);
        }).pipe(
          Effect.provide(Database),
          Effect.retry({ schedule: Schedule.spaced("1 second"), times: 60 }),
        );
      }),
      { timeout: 180_000 },
    );

    afterAll.skipIf(!!process.env.NO_DESTROY)(stack.destroy(), { timeout: 120_000 });

    test(
      "a chat message costs a handful of statements",
      Effect.gen(function* () {
        const run = `statements-${crypto.randomUUID().slice(0, 8)}`;
        const sql = yield* SqlClient;
        const MESSAGES = 20;
        const cost = yield* Effect.gen(function* () {
          // The first messages start every object: what follows is the steady state.
          yield* post("c-1", 0, 5);
          yield* sql`SELECT pg_stat_statements_reset()`;
          const before = yield* measure(run);
          yield* post("c-1", 5, MESSAGES);
          const after = yield* measure(run);
          return {
            statements: (after.statements - before.statements) / MESSAGES,
            rows: (after.rows - before.rows) / MESSAGES,
            bytes: (after.bytes - before.bytes) / MESSAGES,
          };
        }).pipe(Effect.provide(chatOn(run)));
        yield* Effect.logInfo("per message", cost);
        // 137 statements, 9 rows and 4,144 bytes on 2.0.0-beta.88, where every
        // read and every key written was a statement of its own, and rows
        // repeated what their key and the event they copy already say.
        expect(cost.statements).toBeLessThanOrEqual(14);
        expect(cost.rows).toBeLessThanOrEqual(8);
        expect(cost.bytes).toBeLessThanOrEqual(2_500);
      }).pipe(Effect.provide(Database)),
      { timeout: 180_000 },
    );

    test(
      "an instance reads a small object in one statement, and then from memory",
      Effect.gen(function* () {
        const object = fresh("small");
        const writer = yield* storageOf(object);
        yield* writer.put({ "a:1": 1, "a:2": 2, "b:1": { nested: true }, meta: "m" });
        // Another instance of the object, as its next runner starts it.
        const storage = yield* storageOf(object);
        const used = yield* statements(
          Effect.gen(function* () {
            expect(yield* storage.get("meta")).toBe("m");
            expect(yield* storage.get("missing")).toBeUndefined();
            expect([...(yield* storage.list({ prefix: "a:" }))]).toEqual([
              ["a:1", 1],
              ["a:2", 2],
            ]);
            expect([...(yield* storage.list({ reverse: true, limit: 1 })).keys()]).toEqual([
              "meta",
            ]);
            expect(yield* storage.get("b:1")).toEqual({ nested: true });
          }),
        );
        expect(used).toBe(1);
      }).pipe(Effect.provide(Database)),
      { timeout: 60_000 },
    );

    test(
      "a transaction commits everything it wrote in one statement",
      Effect.gen(function* () {
        const object = fresh("transaction");
        const storage = yield* storageOf(object);
        yield* storage.put({ "row:1": 1, "row:2": 2, "row:3": 3 });
        const used = yield* statements(
          storage.transaction(
            Effect.gen(function* () {
              yield* storage.put("row:4", 4);
              yield* storage.put({ "row:0": 0, count: 5 });
              expect(yield* storage.delete(["row:2", "row:9"])).toBe(1);
              // It reads what it wrote, in order, over the rows already there.
              expect(yield* storage.get("row:2")).toBeUndefined();
              expect(yield* storage.get("count")).toBe(5);
              expect([...(yield* storage.list({ prefix: "row:", limit: 3 })).keys()]).toEqual([
                "row:0",
                "row:1",
                "row:3",
              ]);
              expect([
                ...(yield* storage.list({ prefix: "row:", reverse: true, limit: 2 })).keys(),
              ]).toEqual(["row:4", "row:3"]);
            }),
          ),
        );
        expect(used).toBe(1);
        expect(yield* rowsOf(object)).toEqual({
          count: "5",
          "row:0": "0",
          "row:1": "1",
          "row:3": "3",
          "row:4": "4",
        });
        // Nothing of a transaction that fails is written, or stays in memory.
        const failed = yield* Effect.exit(
          storage.transaction(
            Effect.gen(function* () {
              yield* storage.put("row:1", "changed");
              yield* storage.delete("row:3");
              return yield* Effect.fail("stop");
            }),
          ),
        );
        expect(Exit.isFailure(failed)).toBe(true);
        expect(yield* storage.get("row:1")).toBe(1);
        expect(yield* storage.get("row:3")).toBe(3);
        expect((yield* rowsOf(object))["row:1"]).toBe("1");
      }).pipe(Effect.provide(Database)),
      { timeout: 60_000 },
    );

    test(
      "a commit by an instance another has overtaken writes nothing",
      Effect.gen(function* () {
        const object = fresh("fenced");
        const first = yield* storageOf(object);
        yield* first.put("count", 1);
        // A runner stalled past its shard lock: the next runner starts the object too.
        const second = yield* storageOf(object);
        expect(yield* second.get("count")).toBe(1);
        yield* second.put("count", 2);
        // The first resumes, and decides from the count it read.
        const stale = yield* Effect.exit(
          first.transaction(
            Effect.gen(function* () {
              const count = (yield* first.get<number>("count")) ?? 0;
              yield* first.put({ count: count + 1, "event:1": "from the stale instance" });
            }),
          ),
        );
        expect(Exit.isFailure(stale)).toBe(true);
        expect(Exit.isFailure(stale) && Predicate.isTagged(Cause.squash(stale.cause), FENCED)).toBe(
          true,
        );
        expect(yield* rowsOf(object)).toEqual({ count: "2" });
        // Run again, it reads what the other committed.
        yield* first.transaction(
          Effect.gen(function* () {
            const count = (yield* first.get<number>("count")) ?? 0;
            yield* first.put("count", count + 1);
          }),
        );
        expect(yield* rowsOf(object)).toEqual({ count: "3" });
        // And the second is the one overtaken now.
        expect(Exit.isFailure(yield* Effect.exit(second.delete("count")))).toBe(true);
        expect(yield* rowsOf(object)).toEqual({ count: "3" });
      }).pipe(Effect.provide(Database)),
      { timeout: 60_000 },
    );

    test(
      "an instance that has not committed for a while asks before it answers from memory",
      Effect.gen(function* () {
        const object = fresh("idle");
        const first = yield* storageOf(object);
        yield* first.put({ count: 1, "outbox:1": "staged" });
        // Answered from memory while the database confirmed its version lately.
        expect(yield* statements(first.get("count"))).toBe(0);
        // It stalls past its shard lock; the object's next runner commits.
        const second = yield* storageOf(object);
        yield* second.put({ count: 2, "outbox:2": "staged by the next runner" });
        yield* Effect.sleep("6 seconds");
        // Resumed, it reads nothing from what it had: the call fails,
        const read = yield* Effect.exit(first.list({ prefix: "outbox:" }));
        expect(Exit.isFailure(read) && Predicate.isTagged(Cause.squash(read.cause), FENCED)).toBe(
          true,
        );
        // and run again, reads what the other committed.
        expect([...(yield* first.list({ prefix: "outbox:" })).keys()]).toEqual([
          "outbox:1",
          "outbox:2",
        ]);
        expect(yield* first.get("count")).toBe(2);
        // An instance nothing overtook asks once, in one statement, and goes on.
        yield* Effect.sleep("6 seconds");
        expect(yield* statements(Effect.andThen(first.get("count"), first.get("outbox:1")))).toBe(
          1,
        );
      }).pipe(Effect.provide(Database)),
      { timeout: 60_000 },
    );

    test(
      "an instance reads a row again once a sweep may have deleted it",
      Effect.gen(function* () {
        const object = fresh("swept");
        const sql = yield* SqlClient;
        const storage = objectStorage(sql, object, yield* makeInputGate, {
          swept: () => [{ prefix: "receipt:", afterMillis: 1_000 }],
        });
        yield* storage.put({ "receipt:c-1": "accepted", "receipt:c-2": "accepted", state: 1 });
        expect(yield* statements(storage.get("receipt:c-1"))).toBe(0);
        yield* Effect.sleep("1500 millis");
        // The sweep, on another runner.
        yield* sql`DELETE FROM ${sql(TABLE)} WHERE object = ${object} AND key = 'receipt:c-1'`;
        expect(yield* storage.get("receipt:c-1")).toBeUndefined();
        // A row past its window that the sweep has yet to delete is still there.
        expect(yield* storage.get("receipt:c-2")).toBe("accepted");
        expect([...(yield* storage.list({ prefix: "receipt:" })).keys()]).toEqual(["receipt:c-2"]);
        expect(yield* storage.delete("receipt:c-2")).toBe(true);
        expect(yield* storage.get("receipt:c-2")).toBeUndefined();
        // Rows no sweep deletes are still answered from memory.
        expect(yield* statements(storage.get("state"))).toBe(0);
      }).pipe(Effect.provide(Database)),
      { timeout: 60_000 },
    );

    test(
      "an instance lists what a new one reads from the database, whatever it has in memory",
      Effect.gen(function* () {
        const object = fresh("lists");
        const storage = yield* storageOf(object);
        // More rows than an instance reads when it starts, in several prefixes.
        const rows: Record<string, number> = {};
        for (let i = 0; i < 300; i++) rows[`event:${String(i).padStart(6, "0")}`] = i;
        for (let i = 0; i < 40; i++) rows[`receipt:${i}`] = i;
        for (const key of ["meta", "seq", "état", "event", "evenu", "z\u{1F600}", "z\uFFFD"]) {
          rows[key] = 0;
        }
        yield* storage.put(rows);
        const lists: Array<ListOptions> = [
          {},
          { limit: 5 },
          { reverse: true, limit: 5 },
          { prefix: "event:" },
          { prefix: "event:", limit: 10 },
          { prefix: "event:", reverse: true, limit: 10 },
          { prefix: "event:", start: "event:000100", limit: 7 },
          { prefix: "event:", startAfter: "event:000100", end: "event:000110" },
          { prefix: "event:", end: "event:000003", reverse: true },
          { prefix: "event:", start: "event:000290" },
          { prefix: "receipt:", limit: 3 },
          { prefix: "receipt:1" },
          { prefix: "ét" },
          { prefix: "z" },
          { prefix: "none:" },
          { start: "meta", end: "seq" },
          { start: "receipt:", limit: 0 },
          { startAfter: "seq" },
        ];
        // Each list twice on the instance that wrote them, so the second is
        // answered with what the first kept, and once on a new instance.
        const warm = yield* storageOf(object);
        for (const options of [...lists, ...lists]) {
          const expected = [...(yield* (yield* storageOf(object)).list<number>(options))];
          expect([...(yield* storage.list<number>(options))], JSON.stringify(options)).toEqual(
            expected,
          );
          expect([...(yield* warm.list<number>(options))], JSON.stringify(options)).toEqual(
            expected,
          );
        }
        // What stock Postgres answers, for the bounds that depend on its order.
        expect([...(yield* storage.list({ prefix: "z" })).keys()]).toEqual([
          "z\uFFFD",
          "z\u{1F600}",
        ]);
        expect([...(yield* storage.list({ prefix: "even", end: "event:" })).keys()]).toEqual([
          "event",
        ]);
        // Deletes say what was there, without being told twice.
        expect(yield* warm.delete(["meta", "meta", "nothing"])).toBe(1);
        expect(yield* warm.delete("meta")).toBe(false);
        expect(yield* warm.delete("seq")).toBe(true);
        expect([...(yield* warm.list({ start: "meta", end: "seq" })).keys()]).toEqual([
          ...Array.from({ length: 40 }, (_, i) => `receipt:${i}`).sort(),
        ]);
      }).pipe(Effect.provide(Database)),
      { timeout: 120_000 },
    );

    test(
      "a runner acquires its shards after a transient Postgres login failure",
      Effect.gen(function* () {
        const sql = yield* SqlClient;
        // Sequence increments survive a failed login, unlike writes in the login transaction.
        yield* sql`CREATE SEQUENCE runner_logins`;
        yield* Effect.addFinalizer(() => sql`DROP SEQUENCE runner_logins`.pipe(Effect.orDie));
        yield* sql`CREATE FUNCTION interrupt_first_login() RETURNS event_trigger
          LANGUAGE plpgsql AS $$
          BEGIN
            IF current_setting('application_name') = 'retry-runner' THEN
              IF nextval('runner_logins') = 1 THEN
                RAISE EXCEPTION 'connection lost' USING ERRCODE = '08006';
              END IF;
            END IF;
          END $$`;
        yield* Effect.addFinalizer(() =>
          sql`DROP FUNCTION interrupt_first_login()`.pipe(Effect.orDie),
        );
        yield* sql`CREATE EVENT TRIGGER interrupt_runner ON login EXECUTE FUNCTION interrupt_first_login()`;
        yield* Effect.addFinalizer(() =>
          sql`DROP EVENT TRIGGER interrupt_runner`.pipe(Effect.orDie),
        );

        const fixture = fileURLToPath(new URL("./fixtures/retry-runner.ts", import.meta.url));
        const runner = yield* ChildProcess.make("node", [...nodeLoaderArgs(fixture), fixture], {
          env: {
            PATH: yield* optionalEnv("PATH"),
            ALCHEMY_STACK_NAME: "retry-runner",
            ALCHEMY_STAGE: "test",
            CLUSTER_DATABASE_URL: `${url}?application_name=retry-runner`,
            CLUSTER_RUNNER_HOST: "127.0.0.1",
            CLUSTER_LISTEN_HOST: "127.0.0.1",
          },
          extendEnv: false,
          killSignal: "SIGKILL",
          stderr: "inherit",
        });
        const locks = yield* sql`SELECT 1 FROM pg_locks JOIN pg_stat_activity USING (pid)
          WHERE application_name = 'retry-runner' AND locktype = 'advisory'
            AND granted AND objsubid = 2 LIMIT 1`.pipe(
          Effect.repeat({
            schedule: Schedule.exponential("100 millis"),
            until: (rows) => rows.length > 0,
            times: 8,
          }),
          Effect.raceFirst(runner.exitCode.pipe(Effect.as([]))),
        );
        expect(locks).toHaveLength(1);
        const [attempts] = yield* sql`SELECT last_value >= 2 AS retried FROM runner_logins`;
        expect(attempts?.retried).toBe(true);
      }).pipe(Effect.scoped, Effect.provide(Database)),
      { timeout: 30_000 },
    );
  },
);
