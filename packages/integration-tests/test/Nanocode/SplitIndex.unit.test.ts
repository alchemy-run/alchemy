import { Database, type SQLQueryBindings } from "bun:sqlite";
import { expect, test } from "@alchemy.run/test";
import type { NativeDurableObjectState } from "alchemy/Workers/Workerd/DurableObjectState";
import * as Effect from "effect/Effect";
import { Feed, over } from "../../../nanocode/src/internal/feed.ts";
import { index, type Append } from "../../../nanocode/src/internal/splitIndex.ts";
import { SplitLog } from "../../../nanocode/src/internal/splitLog.ts";

const event = (seq: number, type: string, payload: unknown = {}, request_id = "one") =>
  ({
    seq,
    request_id,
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

/** One whole turn, whose first event has this number. */
const turn = (seq: number, id: string) => [
  event(seq, "input.accepted", { kind: "prompt", input: "ask " + id }, id),
  event(seq + 1, "run.started", {}, id),
  event(seq + 2, "assistant.message", { text: "answer " + id }, id),
  event(seq + 3, "run.completed", {}, id),
];

/** What a reader gets once the runner read `rows` from the log. */
const readLog = (
  storage: NativeDurableObjectState["storage"],
  feed: Feed,
  rows: Append["events"],
  history: Append["history"] = { take: 10 },
) => {
  const running = [...rows];
  const events = running.splice(0, over(running));
  const { head } = index(storage, feed)!;
  return index(storage, feed, { head, events, running, history, completed: true })!;
};
const texts = (entries: ReadonlyArray<{ seq: number; item: object }>) =>
  entries.map(({ seq, item }) => [seq, (item as { text: string }).text]);

test.effect(
  "a running turn shows before the log holds it, and is stored once it is over",
  () =>
    Effect.gen(function* () {
      const { db, storage } = yield* database;
      const feed = new Feed();
      feed.add(turn(1, "a"));
      const first = turn(65536, "a");
      readLog(storage, feed, first);
      const [prompt, started, answer, completed] = turn(14, "b");
      const last = feed.add([prompt!, started!, answer!]).at(-1)!.seq;
      const during = readLog(storage, feed, []).snapshot!;
      expect(during.checkpoint).toMatchObject({ active: "b", ordinal: 4 });
      expect(during.feed).toBe(last);
      const all = [
        [1, "ask a"],
        [2, "answer a"],
        [3, "ask b"],
        [4, "answer b"],
      ];
      expect(texts(during.entries)).toEqual(all);
      expect(
        texts(readLog(storage, feed, [], { take: 3, order: "desc" }).snapshot!.entries),
      ).toEqual(all.slice(1).reverse());
      const page = readLog(storage, feed, [], { take: 1, after: 2 }).snapshot!;
      expect([texts(page.entries), page.next]).toEqual([[[3, "ask b"]], 3]);
      expect(db.query("SELECT 1 FROM alchemy_transcript WHERE seq>0").all()).toHaveLength(2);

      // Its end is published before the log can be read to hold it.
      feed.add([completed!]);
      const ended = readLog(storage, feed, []).snapshot!;
      expect(ended.checkpoint.active).toBeUndefined();
      expect(ended.completed?.toSorted()).toEqual(["a", "b"]);
      const after = readLog(storage, feed, turn(589824, "b")).snapshot!;
      expect(texts(after.entries)).toEqual(all);
      expect(db.query("SELECT 1 FROM alchemy_transcript WHERE seq>0").all()).toHaveLength(4);
    }).pipe(Effect.scoped),
  { tags: ["unit", "provider:nanocode"] },
);

test.effect(
  "a log that numbers its events again adds none twice and hides none",
  () =>
    Effect.gen(function* () {
      const { storage } = yield* database;
      const feed = new Feed();
      readLog(storage, feed, [...turn(100, "a"), ...turn(200, "b")]);
      expect(index(storage, feed)!.head.cursor).toBe(203);
      const { head, snapshot } = readLog(storage, feed, [
        ...turn(5000, "a"),
        ...turn(5100, "b"),
        ...turn(5200, "c"),
      ]);
      expect(texts(snapshot!.entries)).toEqual([
        [1, "ask a"],
        [2, "answer a"],
        [3, "ask b"],
        [4, "answer b"],
        [5, "ask c"],
        [6, "answer c"],
      ]);
      expect(head.cursor).toBe(5203);
    }).pipe(Effect.scoped),
  { tags: ["unit", "provider:nanocode"] },
);

test.effect(
  "an object that restarted during a turn still says that it runs",
  () =>
    Effect.gen(function* () {
      const { storage } = yield* database;
      const [prompt, started, answer] = turn(100, "a");
      const feed = new Feed();
      feed.add([event(9, "model.call.started", {}, "a")]);
      expect(readLog(storage, feed, []).snapshot!.checkpoint.active).toBe("a");
      const { snapshot } = readLog(storage, feed, [prompt!, started!, answer!]);
      expect(snapshot!.checkpoint.active).toBe("a");
      expect(texts(snapshot!.entries)).toEqual([
        [1, "ask a"],
        [2, "answer a"],
      ]);
    }).pipe(Effect.scoped),
  { tags: ["unit", "provider:nanocode"] },
);

test.effect(
  "a turn that never said how it ended is over when the next one starts",
  () =>
    Effect.gen(function* () {
      const { storage } = yield* database;
      const feed = new Feed();
      const lost = turn(100, "a").slice(0, 3);
      const next = turn(200, "b").slice(0, 2);
      expect(over(lost)).toBe(0);
      expect(over([...lost, ...next])).toBe(3);
      const { snapshot } = readLog(storage, feed, [...lost, ...next]);
      expect(snapshot!.checkpoint.active).toBe("b");
      const again = readLog(storage, feed, [...turn(700, "a").slice(0, 3), ...turn(800, "b")]);
      expect(texts(again.snapshot!.entries)).toEqual([
        [1, "ask a"],
        [2, "answer a"],
        [3, "ask b"],
        [4, "answer b"],
      ]);
      expect(again.snapshot!.checkpoint.active).toBeUndefined();
    }).pipe(Effect.scoped),
  { tags: ["unit", "provider:nanocode"] },
);

test(
  "a runner that numbers its events from the start again does not move the feed back",
  async () => {
    const add = (feed: Feed, ...seqs: number[]) =>
      feed.add(seqs.map((seq) => event(seq, "context.notice"))).map(({ seq }) => seq);
    const feed = new Feed();
    const numbers = [...add(feed, 1, 2, 20), ...add(feed, 13, 14), ...add(feed, 4)];
    // An object that restarts goes on above the numbers of the one before.
    await new Promise((resolve) => setTimeout(resolve, 20));
    const restarted = new Feed();
    numbers.push(restarted.read().seq, ...add(restarted, 5, 6));
    expect(numbers).toEqual([...new Set(numbers)].sort((a, b) => a - b));
    expect(add(feed, 0)).toEqual([0]);
  },
  { tags: ["unit", "provider:nanocode"] },
);

test.effect(
  "a steer read from an earlier page is one item, and its ID is kept beside the checkpoint",
  () =>
    Effect.gen(function* () {
      const { storage } = yield* database;
      const feed = new Feed();
      const steer = (seq: number) =>
        event(seq, "input.accepted", { kind: "steer", request_id: "steer-1", input: "stop" });
      const [prompt, started, answer, completed] = turn(10, "one");
      const rows = [prompt!, started!, steer(30), answer!, steer(40)];
      expect(readLog(storage, feed, rows).snapshot!.steers).toEqual(["steer-1"]);
      const { entries, checkpoint, steers } = readLog(storage, feed, [
        ...rows,
        completed!,
      ]).snapshot!;
      expect(texts(entries).map(([, text]) => text)).toEqual(["ask one", "stop", "answer one"]);
      expect(steers).toEqual(["steer-1"]);
      expect(JSON.stringify(checkpoint)).not.toContain("steer-1");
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
      const feed = new Feed();
      const { head } = index(storage, feed)!;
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
      const first = index(storage, feed, page);
      expect(first?.snapshot).toMatchObject({ entries: [{ item: { text: "hi" } }] });
      expect(first?.snapshot?.next).toEqual(expect.any(Number));
      // Only the last page lists the finished requests.
      expect(first?.snapshot?.completed).toBeUndefined();
      const last = index(storage, feed, {
        ...page,
        events: [],
        history: { take: 1, after: first?.snapshot?.next },
      });
      expect(last?.snapshot).toMatchObject({ next: undefined, completed: ["one"] });

      // The SDK deletes the object's database with the session.
      db.run("DROP TABLE alchemy_transcript");
      db.run("DROP TABLE alchemy_completed");
      expect(index(storage, feed, page)).toBeUndefined();
      const next = index(storage, feed)!.head;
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
