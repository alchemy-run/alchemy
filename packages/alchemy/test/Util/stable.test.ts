import { describe, expect, test } from "@alchemy.run/test";
import {
  stableJson,
  stableJsonDocument,
  stablePrunedJson,
  stablePrunedValue,
  stableStringify,
  stableValue,
} from "@/Util/stable";

describe("stable JSON", { tags: ["unit", "local"] }, () => {
  test("stableValue sorts keys at every depth and keeps array order", () => {
    expect(JSON.stringify(stableValue({ b: 1, a: { d: [3, 1], c: 2 } }))).toBe(
      '{"a":{"c":2,"d":[3,1]},"b":1}',
    );
  });

  test("stableValue drops undefined members, so they compare like absent ones", () => {
    expect(stableValue({ a: 1, b: undefined })).toEqual({ a: 1 });
    expect(Object.keys(stableValue({ a: 1, b: undefined }) as object)).toEqual(["a"]);
  });

  test("keys are ordered the same on every machine, not by the process locale", () => {
    // `en` collation: case-insensitive first, so `apple` sorts before `Banana`;
    // and `t` before `z`, which an Estonian locale would reverse.
    expect(Object.keys(stableValue({ z: 1, Banana: 2, t: 3, apple: 4 }) as object)).toEqual([
      "apple",
      "Banana",
      "t",
      "z",
    ]);
    expect(["z", "t"].sort((a, b) => a.localeCompare(b, "et"))).toEqual(["z", "t"]);
  });

  test("stableJson keeps null members", () => {
    expect(stableJson({ b: null, a: 1 })).toBe('{"a":1,"b":null}');
    expect(stableJson(undefined)).toBe("null");
  });

  test("stableStringify drops null members", () => {
    expect(stableStringify({ b: null, a: 1 })).toBe('{"a":1}');
  });

  test("stableJsonDocument compares documents however they are spaced or ordered", () => {
    expect(stableJsonDocument('{ "b": 1, "a": [ 2 ] }')).toBe(stableJsonDocument({ a: [2], b: 1 }));
    expect(stableJsonDocument('{"a":[2],"b":1}')).toBe('{"a":[2],"b":1}');
  });

  test("stableJsonDocument returns text that doesn't parse unchanged", () => {
    expect(stableJsonDocument("not json")).toBe("not json");
    expect(stableJsonDocument(undefined)).toBeUndefined();
  });

  test("stablePrunedValue drops null, empty strings, and emptied arrays and objects", () => {
    expect(
      stablePrunedValue({
        b: "",
        a: { keep: 0, gone: null, nested: { empty: [] } },
        list: [null, "", "x", {}],
        flag: false,
      }),
    ).toEqual({ a: { keep: 0 }, flag: false, list: ["x"] });
    expect(stablePrunedValue({ a: [], b: {} })).toBeUndefined();
  });

  test("stablePrunedJson treats an unset value and an emptied one alike", () => {
    expect(stablePrunedJson(undefined)).toBe("null");
    expect(stablePrunedJson({ labels: {} })).toBe("null");
    expect(stablePrunedJson({ y: 1, x: "" })).toBe('{"y":1}');
  });
});
