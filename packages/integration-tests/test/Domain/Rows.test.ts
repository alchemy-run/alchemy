import {
  entryBase,
  eventBase,
  packRow,
  sameJson,
  unpackRow,
} from "@alchemy.run/domain/internal/Rows";
import { describe, expect, it } from "@alchemy.run/test";

const values: ReadonlyArray<unknown> = [
  undefined,
  null,
  0,
  -0,
  1,
  1.5,
  Number.NaN,
  Number.POSITIVE_INFINITY,
  "",
  "a",
  true,
  false,
  [],
  [1, 2],
  [2, 1],
  [undefined],
  [null],
  [() => 1],
  {},
  { a: 1 },
  { a: 1, b: 2 },
  { b: 2, a: 1 },
  { a: 1, b: undefined },
  { a: 1, f: () => 1 },
  { a: { b: [1, { c: "d" }] } },
  { a: { b: [1, { c: "e" }] } },
  { 2: "x", 1: "y" },
  { 1: "y", 2: "x" },
  new Date(0),
  "1970-01-01T00:00:00.000Z",
  new Map([["a", 1]]),
];

describe("Rows", { tags: ["unit"] }, () => {
  it("sameJson answers as comparing JSON.stringify does, for every pair", () => {
    for (const a of values) {
      for (const b of values) {
        expect([a, b, sameJson(a, b)]).toEqual([a, b, JSON.stringify(a) === JSON.stringify(b)]);
      }
    }
  });

  it("a packed row reads back as it was, and one that would not is stored whole", () => {
    const entry = {
      seq: 3,
      event: { _tag: "Ticked" },
      envelope: { id: "a", stream: "View/a", seq: 3, at: 1, commandId: "c", correlationId: "c" },
      state: null,
    };
    const packed = packRow(entry, (row) => entryBase(3)(row));
    expect(packed).not.toEqual(entry);
    expect(unpackRow(packed, (row) => entryBase(3)(row))).toEqual(entry);
    // Its fields in another order: stored as it is.
    const reordered = { event: entry.event, seq: 3, envelope: entry.envelope, state: null };
    expect(packRow(reordered, (row) => entryBase(3)(row))).toBe(reordered);
  });

  it("an envelope is stored short, and reads back whatever its ids are", () => {
    const uuid = "9249bb28-cb13-423b-8e27-f8d5e6c1b309";
    const trace = {
      traceId: "2bb5b8c8eb606259337f4b1272664c4a",
      spanId: "5106d02efbe94eb7",
      sampled: true,
    };
    const event = (envelope: object) => ({
      event: { _tag: "Noted" },
      envelope: { id: "n-1", stream: "Note/n-1", seq: 7, at: 1798585685988, ...envelope },
    });
    const traced = event({ commandId: uuid, correlationId: uuid, trace });
    expect(JSON.stringify(packRow(traced, eventBase(7))).length).toBeLessThan(140);
    expect(JSON.stringify(traced).length).toBeGreaterThan(300);
    for (const envelope of [
      { commandId: uuid, correlationId: uuid, trace },
      { commandId: uuid, correlationId: uuid, trace: { ...trace, sampled: false } },
      { commandId: uuid, correlationId: uuid },
      { commandId: uuid.toUpperCase(), correlationId: uuid.toUpperCase() },
      { commandId: "mine", correlationId: "another" },
      // As a UUID is stored: taken for what it is.
      { commandId: "~kkm7KMsTQjuOJ_jV5sGzCQ", correlationId: "~kkm7KMsTQjuOJ_jV5sGzCQ" },
      { commandId: uuid, correlationId: uuid, trace: { ...trace, traceId: "not hex" } },
      { commandId: uuid, correlationId: uuid, rollup: 3 },
    ]) {
      const row = event(envelope);
      const stored = JSON.parse(JSON.stringify(packRow(row, eventBase(7))));
      expect(unpackRow(stored, eventBase(7))).toEqual(row);
    }
    // A row 2.0.0-beta.88 packed.
    const released = {
      "~": 1,
      event: { _tag: "Noted" },
      envelope: { stream: "Note/n-1", at: 1, commandId: "c-1" },
    };
    expect(unpackRow(released, eventBase(7))).toEqual({
      event: { _tag: "Noted" },
      envelope: {
        id: "n-1",
        stream: "Note/n-1",
        seq: 7,
        at: 1,
        commandId: "c-1",
        correlationId: "c-1",
      },
    });
  });
});
