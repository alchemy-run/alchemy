import {
  advanceTail,
  formatNanos,
  linesSince,
  newestLines,
  startTail,
  TAIL_OVERLAP_MS,
  timestampNanos,
  type RawLogRow,
} from "@alchemy.run/railway/internal/Logs";
import { describe, expect, it } from "@alchemy.run/test";

const at = (seconds: number) => new Date(Date.UTC(2026, 11, 15, 23, 0, 0) + seconds * 1000);
const nanos = (seconds: number) => BigInt(at(seconds).getTime()) * 1_000_000n;
const OVERLAP_NS = BigInt(TAIL_OVERLAP_MS) * 1_000_000n;
// Railway timestamps carry nanoseconds.
const ts = (seconds: number) => at(seconds).toISOString().replace("Z", "000000Z");
// A timestamp inside second 0 with the given nanosecond fraction, e.g. "123900000".
const frac = (fraction: string) => `${at(0).toISOString().slice(0, 19)}.${fraction}Z`;
const row = (seconds: number | string, message: string, replica = "inst-1"): RawLogRow => ({
  timestamp: typeof seconds === "string" ? seconds : ts(seconds),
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

  it("parses timestamps to the nanosecond, whatever the fraction's width", () => {
    expect(timestampNanos(frac("123900000"))).toBe(nanos(0) + 123_900_000n);
    expect(timestampNanos(frac("1239"))).toBe(nanos(0) + 123_900_000n);
    expect(timestampNanos(frac("000000001"))).toBe(nanos(0) + 1n);
    expect(timestampNanos(ts(0).replace("Z", "+00:00"))).toBe(nanos(0));
    expect(timestampNanos("yesterday")).toBeUndefined();
    expect(formatNanos(nanos(0) + 123_100_001n)).toBe(frac("123100001"));
  });

  it("orders lines inside one millisecond by their full timestamp", () => {
    const rows = [
      row(frac("123900000"), "tick"),
      row(frac("1231"), "ready"),
      row(frac("123500000"), "middle"),
    ];
    expect(messages(newestLines(rows, 10))).toEqual(["ready", "middle", "tick"]);
    expect(messages(linesSince(rows, at(0).getTime() + 123, 2))).toEqual(["ready", "middle"]);
    // `since` has millisecond precision: a line earlier in the same millisecond is in range.
    expect(
      messages(linesSince([row(frac("122999999"), "before"), ...rows], at(0).getTime() + 123, 10)),
    ).toEqual(["ready", "middle", "tick"]);
  });

  it("starts at the newest line and does not replay history", () => {
    const cursor = startTail([row(10, "seed")], at(99).getTime());
    expect(cursor.startNs).toBe(nanos(10));
    expect(cursor.anchorNs).toBe(nanos(10) - OVERLAP_NS);

    const { lines } = advanceTail(
      cursor,
      [row(6, "history"), row(10, "seed"), row(10, "seed", "inst-2"), row(11, "live")],
      500,
    );
    // The seed line is not repeated; another replica's line at the same instant is.
    expect(messages(lines)).toEqual(["seed", "live"]);
  });

  it("does not replay a line earlier in the seed's millisecond", () => {
    const cursor = startTail([row(frac("123900000"), "seed")], at(99).getTime());
    expect(cursor.startNs).toBe(nanos(0) + 123_900_000n);
    const { lines } = advanceTail(
      cursor,
      [
        row(frac("123100000"), "history", "inst-2"),
        row(frac("123900000"), "seed"),
        row(frac("123950000"), "live"),
      ],
      500,
    );
    expect(messages(lines)).toEqual(["live"]);
  });

  it("starts a little before now when the service has no logs yet", () => {
    const now = at(0).getTime();
    const cursor = startTail([], now);
    expect(cursor.startNs).toBe(BigInt(now) * 1_000_000n - OVERLAP_NS);
    const { lines } = advanceTail(cursor, [row(-2, "first ever")], 500);
    expect(messages(lines)).toEqual(["first ever"]);
  });

  it("picks up a line indexed after a newer one, inside the overlap", () => {
    let cursor = startTail([row(0, "seed")], at(0).getTime());
    let step = advanceTail(cursor, [row(0, "seed"), row(10, "replica 1")], 500);
    expect(messages(step.lines)).toEqual(["replica 1"]);
    cursor = step.cursor;
    expect(cursor.anchorNs).toBe(nanos(10) - OVERLAP_NS);
    expect(cursor.anchor).toBe(ts(5));

    step = advanceTail(
      cursor,
      [row(8, "replica 2, late", "inst-2"), row(10, "replica 1"), row(12, "next")],
      500,
    );
    expect(messages(step.lines)).toEqual(["replica 2, late", "next"]);
    expect(step.cursor.anchorNs).toBe(nanos(7));
    // Keys behind the new anchor are dropped; ones it can still read stay.
    expect([...step.cursor.seen.values()].every((ns) => ns >= nanos(7))).toBe(true);
    expect(step.cursor.seen.size).toBe(3);
  });

  it("ignores lines behind the anchor a poll returns anyway", () => {
    const cursor = startTail([row(0, "seed")], at(0).getTime());
    const behind = formatNanos(cursor.anchorNs - 1n);
    const step = advanceTail(cursor, [row(behind, "behind"), row(1, "live")], 500);
    expect(messages(step.lines)).toEqual(["live"]);
    expect(step.cursor.newestNs).toBe(nanos(1));
  });

  it("never moves the anchor back", () => {
    const cursor = startTail([row(20, "seed")], at(0).getTime());
    const step = advanceTail(cursor, [], 500);
    expect(step.cursor.anchorNs).toBe(cursor.anchorNs);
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

  it("steps 1 ns past a full page that all shares the anchor's timestamp", () => {
    const cursor = startTail([row(-1, "seed")], at(-1).getTime());
    const same = frac("123100000");
    const full = [row(same, "a"), row(same, "b"), row(same, "c")];
    const first = advanceTail(cursor, full, 3);
    expect(first.cursor.anchor).toBe(same);
    const stuck = advanceTail(first.cursor, full, 3);
    expect(stuck.lines).toEqual([]);
    expect(stuck.skipped).toBe(true);
    expect(stuck.cursor.anchorNs).toBe(nanos(0) + 123_100_001n);
    expect(stuck.cursor.anchor).toBe(frac("123100001"));

    // A newer line in the same millisecond is still read.
    const next = advanceTail(stuck.cursor, [row(frac("123200000"), "d")], 3);
    expect(messages(next.lines)).toEqual(["d"]);
  });

  it("moves to the next millisecond when a full page is entirely behind the anchor", () => {
    const cursor = startTail([row(-1, "seed")], at(-1).getTime());
    const same = frac("123100000");
    const full = [row(same, "a"), row(same, "b"), row(same, "c")];
    const stuck = advanceTail(advanceTail(cursor, full, 3).cursor, full, 3);
    expect(stuck.cursor.anchor).toBe(frac("123100001"));

    // A server comparing the anchor to the millisecond returns the same page,
    // now entirely behind it: the tail must still move on, not loop forever.
    const truncated = advanceTail(stuck.cursor, full, 3);
    expect(truncated.lines).toEqual([]);
    expect(truncated.skipped).toBe(true);
    expect(truncated.cursor.anchor).toBe(frac("124000000"));

    const next = advanceTail(truncated.cursor, [row(frac("124500000"), "d")], 3);
    expect(messages(next.lines)).toEqual(["d"]);
  });
});
