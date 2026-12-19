import { describe, expect, it, test } from "@alchemy.run/test";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { sha256Object } from "@/Util/sha256";
import {
  normalizeNulls,
  stableJson,
  stableJsonDocument,
  stablePrunedJson,
  stablePrunedValue,
  stableStringify,
  stableValue,
} from "@/Util/stable";

/** A document with keys at several depths, inside arrays, and of mixed case. */
const document = {
  Version: "2012-10-17",
  Statement: [
    {
      Effect: "Allow",
      Action: ["s3:GetObject", "s3:ListBucket"],
      Resource: "*",
      Condition: { StringEquals: { "aws:sourceVpce": "vpce-1", "aws:SourceAccount": "1" } },
    },
  ],
  tags: { b: "2", a: "1", B: "3" },
};

/** `value` rebuilt with every object's keys in reverse order. */
const reverseKeys = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(reverseKeys)
    : value !== null && typeof value === "object"
      ? Object.fromEntries(
          Object.entries(value)
            .reverse()
            .map(([key, nested]) => [key, reverseKeys(nested)]),
        )
      : value;

const keysAtEveryDepth = (value: unknown): string[][] =>
  Array.isArray(value)
    ? value.flatMap(keysAtEveryDepth)
    : value !== null && typeof value === "object"
      ? [Object.keys(value), ...Object.values(value).flatMap(keysAtEveryDepth)]
      : [];

describe("stableValue", { tags: ["unit", "local"] }, () => {
  test("sorts the keys of every object, inside arrays too", () => {
    expect(JSON.stringify(stableValue({ b: 1, a: { d: [{ z: 1, y: 2 }], c: 2 } }))).toBe(
      '{"a":{"c":2,"d":[{"y":2,"z":1}]},"b":1}',
    );
  });

  test("gives the same result however the keys were ordered", () => {
    expect(JSON.stringify(stableValue(reverseKeys(document)))).toBe(
      JSON.stringify(stableValue(document)),
    );
  });

  test("keeps array order: arrays are ordered data", () => {
    expect(stableValue([3, 1, 2])).toEqual([3, 1, 2]);
    expect(stableValue([{ b: 1 }, { a: 1 }])).toEqual([{ b: 1 }, { a: 1 }]);
  });

  test("drops undefined members, so they compare like absent ones", () => {
    expect(Object.keys(stableValue({ a: 1, b: undefined, c: { d: undefined } }) as object)).toEqual(
      ["a", "c"],
    );
    expect(stableValue({ c: { d: undefined } })).toEqual({ c: {} });
  });

  test("keeps null members and undefined array items", () => {
    expect(stableValue({ a: null })).toEqual({ a: null });
    expect(stableValue([undefined, null])).toEqual([undefined, null]);
  });

  test("returns primitives unchanged", () => {
    for (const value of [undefined, null, 0, -1.5, "", "x", true, false, 10n]) {
      expect(stableValue(value)).toBe(value);
    }
  });

  test("leaves class instances, Dates and Redacted values as they are", () => {
    class Box {
      constructor(
        readonly b: number,
        readonly a: number,
      ) {}
    }
    const box = new Box(1, 2);
    const date = new Date(0);
    const secret = Redacted.make("s");
    const result = stableValue({ box, date, secret }) as Record<string, unknown>;
    expect(result.box).toBe(box);
    expect(result.date).toBe(date);
    expect(result.secret).toBe(secret);
  });

  test("leaves null-prototype objects as they are, like other non-plain objects", () => {
    const bare = Object.assign(Object.create(null), { b: 1, a: 2 });
    expect((stableValue({ bare }) as { bare: unknown }).bare).toBe(bare);
  });

  test("does not modify its input", () => {
    const input = { b: [{ d: 1, c: undefined }], a: 1 };
    const before = JSON.stringify(input);
    stableValue(input);
    expect(JSON.stringify(input)).toBe(before);
    expect(Object.keys(input)).toEqual(["b", "a"]);
    expect("c" in input.b[0]!).toBe(true);
  });

  test("is idempotent", () => {
    const once = stableValue(document);
    expect(stableValue(once)).toEqual(once);
    expect(JSON.stringify(stableValue(once))).toBe(JSON.stringify(once));
  });

  test("orders keys the same on every machine, not by the process locale", () => {
    // `en` collation: case-insensitive first, so `apple` sorts before `Banana`
    // and `a` before `B`; and `t` before `z`, which an Estonian locale reverses.
    expect(Object.keys(stableValue({ z: 1, Banana: 2, t: 3, apple: 4 }) as object)).toEqual([
      "apple",
      "Banana",
      "t",
      "z",
    ]);
    expect(["z", "t"].sort((a, b) => a.localeCompare(b, "et"))).toEqual(["z", "t"]);
    expect(Object.keys(stableValue(document.tags) as object)).toEqual(["a", "b", "B"]);
  });

  test("orders numeric-looking keys after JSON's own integer-key ordering", () => {
    // Integer-like keys always come first in a JS object, whatever order they
    // were inserted in, so the canonical form follows that rule too.
    expect(JSON.stringify(stableValue({ b: 1, "10": 2, "2": 3, a: 4 }))).toBe(
      '{"2":3,"10":2,"a":4,"b":1}',
    );
  });

  it.effect("keeps sha256Object hashes stable, since resources store them", () =>
    Effect.gen(function* () {
      // Computed with the implementation before this change; a different
      // hash would make every stored `sourceHash`-style attribute look changed.
      expect(
        yield* sha256Object({
          sourceHash: "abc",
          config: {
            Runtime: "nodejs22.x",
            architectures: ["arm64"],
            Handler: "index.handler",
            env: { B: "2", a: "1" },
          },
          s3: { key: "k", bucket: "b" },
        }),
      ).toBe("f832b794861c904a7a9f8ee4a0d9224bb82d6f5af2ab95228234407d4b7550e0");
    }),
  );
});

describe("normalizeNulls", { tags: ["unit", "local"] }, () => {
  test("turns null into undefined and drops the members it empties", () => {
    expect(normalizeNulls({ a: null, b: { c: null, d: 1 } })).toEqual({ b: { d: 1 } });
    expect(Object.keys(normalizeNulls({ a: null, b: 1 }))).toEqual(["b"]);
  });

  test("keeps array positions: a null item becomes undefined", () => {
    expect(normalizeNulls([null, 1])).toEqual([undefined, 1]);
  });

  test("returns undefined for null and primitives unchanged", () => {
    expect(normalizeNulls(null)).toBeUndefined();
    expect(normalizeNulls(0)).toBe(0);
    expect(normalizeNulls("")).toBe("");
  });
});

describe("stableJson", { tags: ["unit", "local"] }, () => {
  test("serializes the stable form with null members kept", () => {
    expect(stableJson({ b: null, a: 1 })).toBe('{"a":1,"b":null}');
  });

  test("compares equal for documents that differ only in key order", () => {
    expect(stableJson(reverseKeys(document))).toBe(stableJson(document));
  });

  test("tells apart a null member and an absent one", () => {
    expect(stableJson({ a: null })).not.toBe(stableJson({}));
  });

  test("treats an undefined member like an absent one", () => {
    expect(stableJson({ a: undefined })).toBe(stableJson({}));
  });

  test("serializes undefined as null, so it always returns a string", () => {
    expect(stableJson(undefined)).toBe("null");
    expect(stableJson(null)).toBe("null");
  });

  test("serializes primitives as JSON", () => {
    expect(stableJson("x")).toBe('"x"');
    expect(stableJson(1)).toBe("1");
    expect(stableJson(false)).toBe("false");
  });

  test("serializes a Date through its toJSON", () => {
    expect(stableJson({ at: new Date(0) })).toBe('{"at":"1970-01-01T00:00:00.000Z"}');
  });
});

describe("stableStringify", { tags: ["unit", "local"] }, () => {
  test("drops null members at every depth", () => {
    expect(stableStringify({ b: null, a: { c: null, d: 1 } })).toBe('{"a":{"d":1}}');
  });

  test("treats a null member, an undefined one, and an absent one alike", () => {
    expect(stableStringify({ a: null })).toBe(stableStringify({}));
    expect(stableStringify({ a: undefined })).toBe(stableStringify({}));
  });

  test("keeps null array items as null", () => {
    expect(stableStringify([null, 1])).toBe("[null,1]");
  });

  test("serializes null and undefined as null", () => {
    expect(stableStringify(null)).toBe("null");
    expect(stableStringify(undefined)).toBe("null");
  });
});

describe("stableJsonDocument", { tags: ["unit", "local"] }, () => {
  test("gives the same string for a document as text or as a value", () => {
    expect(stableJsonDocument(JSON.stringify(document))).toBe(stableJsonDocument(document));
  });

  test("ignores whitespace and key order in the text", () => {
    expect(stableJsonDocument('{\n  "b": 1,\n  "a": [ 2 ]\n}')).toBe('{"a":[2],"b":1}');
    expect(stableJsonDocument(JSON.stringify(reverseKeys(document), null, 2))).toBe(
      stableJsonDocument(document),
    );
  });

  test("accepts any JSON text, not only objects", () => {
    expect(stableJsonDocument("[1, 2]")).toBe("[1,2]");
    expect(stableJsonDocument('"x"')).toBe('"x"');
    expect(stableJsonDocument("null")).toBe("null");
  });

  test("returns text that doesn't parse unchanged, so a comparison still sees it change", () => {
    expect(stableJsonDocument("not json")).toBe("not json");
    expect(stableJsonDocument("")).toBe("");
    expect(stableJsonDocument('{"a":')).toBe('{"a":');
  });

  test("returns undefined for undefined", () => {
    expect(stableJsonDocument(undefined)).toBeUndefined();
  });

  test("keeps null members, like stableJson", () => {
    expect(stableJsonDocument('{"a":null}')).toBe('{"a":null}');
  });
});

describe("stablePrunedValue", { tags: ["unit", "local"] }, () => {
  test("drops null, undefined and empty strings", () => {
    expect(stablePrunedValue({ a: null, b: undefined, c: "", d: "x" })).toEqual({ d: "x" });
  });

  test("keeps zero and false: they are set values", () => {
    expect(stablePrunedValue({ zero: 0, no: false })).toEqual({ no: false, zero: 0 });
  });

  test("drops arrays and objects that pruning leaves empty, at every depth", () => {
    expect(
      stablePrunedValue({
        a: { keep: 0, gone: null, nested: { empty: [] } },
        list: [null, "", "x", {}],
        none: [{ a: null }],
      }),
    ).toEqual({ a: { keep: 0 }, list: ["x"] });
  });

  test("returns undefined when nothing is left", () => {
    expect(stablePrunedValue({ a: [], b: {}, c: { d: "" } })).toBeUndefined();
    expect(stablePrunedValue([])).toBeUndefined();
    expect(stablePrunedValue("")).toBeUndefined();
    expect(stablePrunedValue(null)).toBeUndefined();
  });

  test("sorts keys at every depth", () => {
    expect(JSON.stringify(stablePrunedValue({ b: { d: 1, c: 2 }, a: 1 }))).toBe(
      '{"a":1,"b":{"c":2,"d":1}}',
    );
  });

  test("drops values that aren't JSON", () => {
    expect(stablePrunedValue({ fn: () => 1, sym: Symbol("s"), big: 1n, keep: "x" })).toEqual({
      keep: "x",
    });
  });

  test("keeps array order and keeps whitespace-only strings", () => {
    expect(stablePrunedValue(["b", "a", " "])).toEqual(["b", "a", " "]);
  });

  test("does not modify its input", () => {
    const input = { b: [null, { c: "" }], a: "" };
    const before = JSON.stringify(input);
    stablePrunedValue(input);
    expect(JSON.stringify(input)).toBe(before);
  });

  test("is idempotent", () => {
    const once = stablePrunedValue({ b: [null, { d: 1, c: "" }], a: "x" });
    expect(stablePrunedValue(once)).toEqual(once);
  });
});

describe("stablePrunedJson", { tags: ["unit", "local"] }, () => {
  test("treats an unset value and an emptied one alike", () => {
    expect(stablePrunedJson(undefined)).toBe("null");
    expect(stablePrunedJson({ labels: {} })).toBe("null");
    expect(stablePrunedJson({ labels: { a: "" } })).toBe(stablePrunedJson(undefined));
  });

  test("compares equal for values that differ only in key order and unset fields", () => {
    expect(stablePrunedJson({ y: 1, x: "", z: null })).toBe(stablePrunedJson({ y: 1 }));
    expect(stablePrunedJson(reverseKeys(document))).toBe(stablePrunedJson(document));
  });

  test("still sees a real change", () => {
    expect(stablePrunedJson({ a: 1 })).not.toBe(stablePrunedJson({ a: 2 }));
    expect(stablePrunedJson({ a: [1, 2] })).not.toBe(stablePrunedJson({ a: [2, 1] }));
  });
});

describe("every helper", { tags: ["unit", "local"] }, () => {
  test("sorts keys the same way", () => {
    const orders = [
      keysAtEveryDepth(stableValue(document)),
      keysAtEveryDepth(JSON.parse(stableJson(document))),
      keysAtEveryDepth(JSON.parse(stableStringify(document))),
      keysAtEveryDepth(JSON.parse(stableJsonDocument(JSON.stringify(document)))),
      keysAtEveryDepth(JSON.parse(stablePrunedJson(document))),
    ];
    for (const order of orders.slice(1)) expect(order).toEqual(orders[0]);
  });
});
