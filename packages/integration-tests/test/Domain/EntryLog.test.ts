import { applyDelta, deltaOf } from "@alchemy.run/domain/internal/Delta";
import { entryLog } from "@alchemy.run/domain/internal/EntryLog";
import { sameJson } from "@alchemy.run/domain/internal/Rows";
import type { ViewEntry } from "@alchemy.run/domain/Platform";
import { describe, expect, it } from "@alchemy.run/test";
import * as Effect from "effect/Effect";
import { type Stats, simStorage } from "./sim-host.ts";

const entry = (seq: number, state: unknown, event: object = {}): ViewEntry => ({
  seq,
  event: { _tag: "Happened", ...event },
  envelope: { id: "a", stream: "V/a", seq, at: 1, commandId: `c${seq}`, correlationId: `c${seq}` },
  state,
  root: { source: "A/a", seq },
});

const setup = () => {
  const data = new Map<string, unknown>();
  const stats: Stats = { rowsRead: 0 };
  const log = entryLog(simStorage(stats, data));
  return { data, stats, log, bytes: () => JSON.stringify([...data]).length };
};

const seqKey = (seq: number) => `entry:${String(seq).padStart(12, "0")}`;

describe("a view key's entries", { tags: ["unit"] }, () => {
  it("a delta gives back the value it was made from, its fields in their order", () => {
    // Seeded, so a failure is the same one again: mulberry32.
    let seed = 42;
    const random = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const pick = <A>(of: ReadonlyArray<A>) => of[Math.floor(random() * of.length)]!;
    const long = "long ".repeat(20);
    const words = [
      "",
      "a",
      long,
      `${long}more`,
      `more${long}`,
      "\u{1f600}".repeat(40),
      `${"\u{1f600}".repeat(39)}\u{1f601}`,
    ];
    const value = (depth: number): unknown => {
      const kind = random();
      if (depth === 0 || kind < 0.4)
        return random() < 0.6 ? pick(words) : pick([0, 1, 2, null, true]);
      const size = Math.floor(random() * 5);
      if (kind < 0.7) return Array.from({ length: size }, () => value(depth - 1));
      return Object.fromEntries(
        Array.from({ length: size }, () => [
          pick(["x", "y", "z", "1", "__proto__x"]),
          value(depth - 1),
        ]),
      );
    };
    let kept = 0;
    for (let run = 0; run < 20_000; run++) {
      const before = value(3);
      const after = value(3);
      const event = { _tag: "E", field: value(2), ...(random() < 0.3 ? { same: after } : {}) };
      const delta = deltaOf(before, after, event);
      if (delta === undefined) continue;
      kept += 1;
      // It crosses JSON as it is stored.
      const stored = JSON.parse(JSON.stringify(delta));
      expect(sameJson(applyDelta(before, stored, event), after)).toBe(true);
    }
    expect(kept).toBeGreaterThan(15_000);
  });

  it.effect("a state that grows with its events is not stored again for each", () =>
    Effect.gen(function* () {
      const { log, bytes, stats } = setup();
      const written: Array<ViewEntry> = [];
      let items: ReadonlyArray<string> = [];
      for (let seq = 1; seq <= 500; seq++) {
        const before = { items };
        items = [...items, `item ${seq}`];
        const next = entry(seq, { items }, { item: `item ${seq}` });
        written.push(next);
        yield* log.append([next], before, { items });
      }
      // The states alone are 500 * 501 / 2 items: about 1.3 MB.
      expect(JSON.stringify(written.map(({ state }) => state)).length).toBeGreaterThan(1_300_000);
      expect(bytes()).toBeLessThan(200_000);
      expect(yield* log.all).toEqual(written);
      stats.rowsRead = 0;
      expect(yield* log.list({ start: seqKey(400), limit: 10 })).toEqual(written.slice(399, 409));
      expect(stats.rowsRead).toBeLessThan(500);
      expect(yield* log.list({ end: seqKey(401), reverse: true, limit: 10 })).toEqual(
        written.slice(390, 400).reverse(),
      );
    }),
  );

  it.effect("entries read back as written, whatever moves the state between them", () =>
    Effect.gen(function* () {
      const { log, data } = setup();
      const written: Array<ViewEntry> = [];
      const text = "a long line of text, ".repeat(10);
      let state: unknown = null;
      let seq = 0;
      const commit = Effect.fn(function* (states: ReadonlyArray<unknown>, after: unknown) {
        const entries = states.map((to) => entry(++seq, to));
        written.push(...entries);
        yield* log.append(entries, state, after);
        state = after;
        expect(yield* log.all).toEqual(written);
      });
      yield* commit([{ n: 1, text }], { n: 1, text });
      yield* commit(
        [
          { n: 2, text },
          { n: 3, text },
        ],
        { n: 3, text },
      );
      // The state moves with no entry, twice, then with one.
      yield* commit([], { n: 4, text });
      yield* commit([], { n: 5, text });
      yield* commit([{ n: 6, text }], { n: 6, text });
      // The last entry of a commit isn't its last state.
      yield* commit([{ n: 7, text }], { n: 8, text });
      yield* commit([{ n: 9, text }], { n: 9, text });
      // Deleted, and made again.
      yield* commit([null], null);
      yield* commit([{ text, n: 1 }], { text, n: 1 });
      yield* commit([{ n: 1, text }], { n: 1, text });

      // An entry an earlier release wrote keeps its state: read, and gone on from.
      const last = written.length;
      data.set(seqKey(last), written[last - 1]);
      yield* commit([{ n: 2, text }], { n: 2, text });
      for (const row of written) {
        expect(yield* log.list({ start: seqKey(row.seq), limit: 1 })).toEqual([row]);
      }

      // A rewrite removes one in the middle and changes another.
      const kept = written
        .filter((row) => row.seq !== 3)
        .map((row) => (row.seq === 2 ? { ...row, state: { n: 0, text } } : row));
      yield* log.replace(kept, state);
      expect(yield* log.all).toEqual(kept);
      written.splice(0, written.length, ...kept);
      yield* commit([{ n: 3, text }], { n: 3, text });
    }),
  );
});
