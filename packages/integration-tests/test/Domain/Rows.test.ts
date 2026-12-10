import { entryBase, packRow, sameJson, unpackRow } from "@alchemy.run/domain/internal/Rows";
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
});
