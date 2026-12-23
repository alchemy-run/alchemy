import { Database, type SQLQueryBindings } from "bun:sqlite";
import { expect, test } from "@alchemy.run/test";
import type { NativeDurableObjectState } from "alchemy/Workers/Workerd/DurableObjectState";
import * as Effect from "effect/Effect";
import { index, type Append } from "../../../nanocode/src/internal/splitIndex.ts";

const event = (seq: number, type: string, payload: unknown = {}) =>
  ({
    seq,
    request_id: "one",
    created_at: 0,
    event: { source: "agent", event: { type, payload } },
  }) as unknown as Append["events"][number];

test.effect(
  "a page read from a deleted session is not added to the one that has its key",
  () =>
    Effect.gen(function* () {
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
