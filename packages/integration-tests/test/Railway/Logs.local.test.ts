import {
  advanceTail,
  linesSince,
  newestLines,
  startTail,
  TAIL_OVERLAP_MS,
  type RawLogRow,
} from "@alchemy.run/railway/internal/Logs";
import { describe, expect, it } from "@alchemy.run/test";

const at = (seconds: number) => new Date(Date.UTC(2026, 11, 15, 23, 0, 0) + seconds * 1000);
// Railway timestamps carry nanoseconds.
const ts = (seconds: number) => at(seconds).toISOString().replace("Z", "000000Z");
const row = (seconds: number, message: string, replica = "inst-1"): RawLogRow => ({
  timestamp: ts(seconds),
  message,
  deploymentInstanceId: replica,
});
const messages = (lines: ReadonlyArray<{ readonly message: string }>) =>
  lines.map((line) => line.message);

describe("Railway service logs", { tags: ["unit", "provider:railway", "local"] }, () => {
  it("returns the newest lines oldest first, trimming only trailing whitespace", () => {
    const rows = [row(2, "line 3"), row(0, "  line 1\r\n"), row(1, "line 2\n")];
    expect(messages(newestLines(rows, 2))).toEqual(["line 2", "line 3"]);
    expect(messages(newestLines(rows, 10))).toEqual(["  line 1", "line 2", "line 3"]);
  });

  it("returns the first lines at or after since", () => {
    const rows = [row(-1, "too old"), row(0, "first"), row(1, "second"), row(2, "third")];
    const lines = linesSince(rows, at(0).getTime(), 2);
    expect(messages(lines)).toEqual(["first", "second"]);
    expect(lines[0]!.timestamp).toEqual(at(0));
  });

  it("starts at the newest line and does not replay history", () => {
    const cursor = startTail([row(10, "seed")], at(99).getTime());
    expect(cursor.startMs).toBe(at(10).getTime());
    expect(cursor.anchorMs).toBe(at(10).getTime() - TAIL_OVERLAP_MS);

    const { lines } = advanceTail(
      cursor,
      [row(6, "history"), row(10, "seed"), row(10, "seed", "inst-2"), row(11, "live")],
      500,
    );
    // The seed line is not repeated; another replica's line at the same instant is.
    expect(messages(lines)).toEqual(["seed", "live"]);
  });

  it("starts a little before now when the service has no logs yet", () => {
    const now = at(0).getTime();
    const cursor = startTail([], now);
    expect(cursor.startMs).toBe(now - TAIL_OVERLAP_MS);
    const { lines } = advanceTail(cursor, [row(-2, "first ever")], 500);
    expect(messages(lines)).toEqual(["first ever"]);
  });

  it("picks up a line indexed after a newer one, inside the overlap", () => {
    let cursor = startTail([row(0, "seed")], at(0).getTime());
    let step = advanceTail(cursor, [row(0, "seed"), row(10, "replica 1")], 500);
    expect(messages(step.lines)).toEqual(["replica 1"]);
    cursor = step.cursor;
    expect(cursor.anchorMs).toBe(at(10).getTime() - TAIL_OVERLAP_MS);
    expect(cursor.anchor).toBe(at(5).toISOString());

    step = advanceTail(
      cursor,
      [row(8, "replica 2, late", "inst-2"), row(10, "replica 1"), row(12, "next")],
      500,
    );
    expect(messages(step.lines)).toEqual(["replica 2, late", "next"]);
    expect(step.cursor.anchorMs).toBe(at(7).getTime());
    // Keys behind the new anchor are dropped; ones it can still read stay.
    expect([...step.cursor.seen.values()].every((ms) => ms >= at(7).getTime())).toBe(true);
    expect(step.cursor.seen.size).toBe(3);
  });

  it("never moves the anchor back", () => {
    const cursor = startTail([row(20, "seed")], at(0).getTime());
    const step = advanceTail(cursor, [], 500);
    expect(step.cursor.anchorMs).toBe(cursor.anchorMs);
    expect(step.cursor.anchor).toBe(cursor.anchor);
  });

  it("drains a full page from its newest line instead of trailing it", () => {
    const cursor = startTail([row(0, "seed")], at(0).getTime());
    const full = [row(1, "a"), row(2, "b"), row(3, "c")];
    const step = advanceTail(cursor, full, 3);
    expect(messages(step.lines)).toEqual(["a", "b", "c"]);
    expect(step.skipped).toBe(false);
    expect(step.cursor.anchor).toBe(ts(3));

    const next = advanceTail(step.cursor, [row(3, "c"), row(4, "d")], 3);
    expect(messages(next.lines)).toEqual(["d"]);
  });

  it("steps past a full page that all shares the anchor's timestamp", () => {
    const cursor = startTail([row(0, "seed")], at(0).getTime());
    const first = advanceTail(cursor, [row(1, "a"), row(1, "b"), row(1, "c")], 3);
    expect(first.cursor.anchor).toBe(ts(1));
    const stuck = advanceTail(first.cursor, [row(1, "a"), row(1, "b"), row(1, "c")], 3);
    expect(stuck.lines).toEqual([]);
    expect(stuck.skipped).toBe(true);
    expect(stuck.cursor.anchorMs).toBe(at(1).getTime() + 1);
  });
});
