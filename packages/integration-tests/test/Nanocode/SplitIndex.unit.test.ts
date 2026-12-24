import { Database, type SQLQueryBindings } from "bun:sqlite";
import { expect, test } from "@alchemy.run/test";
import type { NativeDurableObjectState } from "alchemy/Workers/Workerd/DurableObjectState";
import * as Effect from "effect/Effect";
import { index, type Append } from "../../../nanocode/src/internal/splitIndex.ts";
import { SplitLog } from "../../../nanocode/src/internal/splitLog.ts";

const event = (seq: number, type: string, payload: unknown = {}) =>
  ({
    seq,
    request_id: "one",
    created_at: 0,
    event: { source: "agent", event: { type, payload } },
  }) as unknown as Append["events"][number];

/** A session object's storage, over an empty SQLite database. */
const database = Effect.gen(function* () {
  const db = yield* Effect.acquireRelease(
    Effect.sync(() => new Database(":memory:")),
    (open) => Effect.sync(() => open.close()),
  );
  const storage = {
    transactionSync: <A>(run: () => A) => db.transaction(run)(),
    sql: {
      exec: (query: string, ...values: SQLQueryBindings[]) => {
        const rows = db.query(query).all(...values);
        return { toArray: () => rows };
      },
    },
  } as unknown as NativeDurableObjectState["storage"];
  return { db, storage };
});

test.effect(
  "a steer read from an earlier page is one item, and its ID is kept beside the checkpoint",
  () =>
    Effect.gen(function* () {
      const { storage } = yield* database;
      const steer = (seq: number) =>
        event(seq, "input.accepted", { kind: "steer", request_id: "steer-1", input: "stop" });
      const read = (events: Append["events"], completed?: boolean) =>
        index(storage, { head: index(storage)!.head, events, history: { take: 10 }, completed })!
          .snapshot!;
      read([
        event(10, "input.accepted", { kind: "prompt", input: "hi" }),
        event(20, "run.started"),
        steer(30),
      ]);
      const { entries, checkpoint, steers } = read([steer(40)], true);
      expect(entries.map(({ item }) => item)).toMatchObject([{ text: "hi" }, { text: "stop" }]);
      expect(steers).toEqual(["steer-1"]);
      expect(JSON.stringify(checkpoint)).not.toContain("steer-1");
      expect(read([])).not.toHaveProperty("steers");
      const log = new SplitLog(undefined, checkpoint, undefined, new Set(steers));
      expect(log.knows("steer-1")).toBe(true);
    }).pipe(Effect.scoped),
  { tags: ["unit", "provider:nanocode"] },
);

test.effect(
  "a page read from a deleted session is not added to the one that has its key",
  () =>
    Effect.gen(function* () {
      const { db, storage } = yield* database;
      const { head } = index(storage)!;
      const page = {
        head,
        events: [
          event(10, "input.accepted", { kind: "prompt", input: "hi" }),
          event(20, "run.started"),
          event(30, "assistant.message", { text: "ok" }),
          event(40, "run.completed"),
        ],
        history: { take: 1 },
        completed: true,
      };
      const first = index(storage, page);
      expect(first?.snapshot).toMatchObject({ entries: [{ item: { text: "hi" } }] });
      expect(first?.snapshot?.next).toEqual(expect.any(Number));
      // Only the last page lists the finished requests.
      expect(first?.snapshot?.completed).toBeUndefined();
      const last = index(storage, {
        ...page,
        events: [],
        history: { take: 1, after: first?.snapshot?.next },
      });
      expect(last?.snapshot).toMatchObject({ next: undefined, completed: ["one"] });

      // The SDK deletes the object's database with the session.
      db.run("DROP TABLE alchemy_transcript");
      db.run("DROP TABLE alchemy_completed");
      expect(index(storage, page)).toBeUndefined();
      const next = index(storage)!.head;
      expect(next.cursor).toBe(0);
      expect(next.generation).not.toBe(head.generation);
    }).pipe(Effect.scoped),
  { tags: ["unit", "provider:nanocode"] },
);

test(
  "a prompt recorded again before its turn finished is one item",
  () => {
    const accepted = (seq: number) => event(seq, "input.accepted", { kind: "prompt", input: "hi" });
    const log = new SplitLog();
    const updates = [
      accepted(10),
      accepted(20),
      event(30, "run.started"),
      accepted(40),
      event(50, "run.started"),
      event(60, "assistant.message", { text: "ok" }),
      event(70, "run.completed"),
    ].flatMap((recorded) => log.accept(recorded));
    expect(updates.filter((update) => update.type === "item")).toMatchObject([
      { seq: 1, item: { type: "user", text: "hi" } },
      { seq: 2, item: { type: "assistant", text: "ok" } },
    ]);
    expect(log.state()).toMatchObject({ status: "idle", queued: [] });
  },
  { tags: ["unit", "provider:nanocode"] },
);
