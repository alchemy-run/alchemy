/**
 * How a value crosses between Verify and the engine, in both directions: JSON, with what
 * JSON has no way to write named. A number that is not finite is `{ "$number": "NaN" }`, a
 * whole number of any size `{ "$bigint": "12" }`, and something the library makes is the
 * call that makes it again, `{ "$library": ["BigDecimal", "make"], "args": [...] }`, which
 * each side runs with its own library. Only the kinds both sides make the same way cross.
 */
import * as BigDecimal from "effect/BigDecimal";
import * as Chunk from "effect/Chunk";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as HashMap from "effect/HashMap";
import * as HashSet from "effect/HashSet";
import * as Predicate from "effect/Predicate";
import * as Rational from "effect/Rational";
import * as Trie from "effect/Trie";

/** What makes each kind again, by module and function: a function is called with the arguments. */
const library: Readonly<Record<string, Readonly<Record<string, unknown>>>> = {
  BigDecimal: { make: BigDecimal.make },
  Rational: { makeUnsafe: Rational.makeUnsafe },
  Chunk: { fromIterable: Chunk.fromIterable },
  HashMap: { fromIterable: HashMap.fromIterable },
  HashSet: { fromIterable: HashSet.fromIterable },
  Trie: { fromIterable: Trie.fromIterable },
  DateTime: {
    makeUnsafe: DateTime.makeUnsafe,
    makeZonedUnsafe: DateTime.makeZonedUnsafe,
    zoneMakeOffset: DateTime.zoneMakeOffset,
  },
  Duration: {
    millis: Duration.millis,
    nanos: Duration.nanos,
    infinity: Duration.infinity,
    negativeInfinity: Duration.negativeInfinity,
  },
};

/** What the library makes that is what it holds, by its module. */
const collections: ReadonlyArray<
  readonly [module: string, is: (value: unknown) => value is Iterable<unknown>]
> = [
  ["Chunk", Chunk.isChunk],
  ["HashMap", HashMap.isHashMap],
  ["HashSet", HashSet.isHashSet],
  ["Trie", (value): value is Trie.Trie<unknown> => Predicate.hasProperty(value, "~effect/Trie")],
];

/** An item of one, and what it holds: a pair is a list of two. */
const toWireWhole = (value: unknown): unknown =>
  Array.isArray(value) ? value.map(toWireWhole) : toWire(value);

/** What a value holds, where it is what it holds, and whether that is in an order of its own. */
export const itemsOf = (
  value: unknown,
): { readonly items: ReadonlyArray<unknown>; readonly ordered: boolean } | undefined => {
  const found = collections.find(([, is]) => is(value));
  return (
    found && {
      items: [...(value as Iterable<unknown>)],
      ordered: found[0] !== "HashMap" && found[0] !== "HashSet",
    }
  );
};

const big = (value: bigint) => ({ $bigint: value.toString() });

/** A value as it is written for the engine: itself, where JSON writes it as it is. */
export const toWire = (value: unknown): unknown => {
  if (typeof value === "number" && !Number.isFinite(value)) return { $number: String(value) };
  if (typeof value === "bigint") return big(value);
  if (BigDecimal.isBigDecimal(value)) {
    return { $library: ["BigDecimal", "make"], args: [big(value.value), value.scale] };
  }
  if (Rational.isRational(value)) {
    return {
      $library: ["Rational", "makeUnsafe"],
      args: [big(value.numerator), big(value.denominator)],
    };
  }
  if (Duration.isDuration(value)) {
    const held = value.value;
    switch (held._tag) {
      case "Millis":
        return { $library: ["Duration", "millis"], args: [toWire(held.millis)] };
      case "Nanos":
        return { $library: ["Duration", "nanos"], args: [big(held.nanos)] };
      case "Infinity":
        return { $library: ["Duration", "infinity"] };
      case "NegativeInfinity":
        return { $library: ["Duration", "negativeInfinity"] };
    }
  }
  // What is what it holds is made again of that.
  for (const [module, is] of collections) {
    if (is(value))
      return { $library: [module, "fromIterable"], args: [[...value].map(toWireWhole)] };
  }
  if (DateTime.isTimeZoneOffset(value)) {
    return { $library: ["DateTime", "zoneMakeOffset"], args: [value.offset] };
  }
  // A zone that is named is read from the machine, which the engine does not do.
  if (DateTime.isDateTime(value) && Number.isFinite(value.epochMilliseconds)) {
    if (DateTime.isUtc(value)) {
      return { $library: ["DateTime", "makeUnsafe"], args: [value.epochMilliseconds] };
    }
    if (DateTime.isTimeZoneOffset(value.zone)) {
      return {
        $library: ["DateTime", "makeZonedUnsafe"],
        args: [value.epochMilliseconds, { timeZone: toWire(value.zone) }],
      };
    }
  }
  return value;
};

/**
 * A replacer for `JSON.stringify` that writes each value with {@link toWire}. It reads the
 * value as it was before its own `toJSON`, which writes what the library makes as data.
 */
export function replacer(this: unknown, key: string, value: unknown): unknown {
  const raw = (this as Record<string, unknown>)[key];
  const wired = toWire(raw);
  return wired === raw ? value : wired;
}

/** A value read back from the engine: what {@link toWire} wrote, made again. */
export const revived = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(revived);
  if (value === null || typeof value !== "object") return value;
  const fields = value as Readonly<Record<string, unknown>>;
  const keys = Object.keys(fields);
  if (keys.length === 1 && keys[0] === "$number") return Number(fields.$number);
  if (keys.length === 1 && keys[0] === "$bigint" && typeof fields.$bigint === "string") {
    return BigInt(fields.$bigint);
  }
  const call = fields.$library;
  if (Array.isArray(call) && call.length === 2) {
    const made = library[call[0] as string]?.[call[1] as string];
    if (made !== undefined) {
      if (!("args" in fields)) return made;
      if (typeof made === "function" && Array.isArray(fields.args)) {
        return (made as (...args: ReadonlyArray<unknown>) => unknown)(...fields.args.map(revived));
      }
    }
  }
  return Object.fromEntries(Object.entries(fields).map(([name, held]) => [name, revived(held)]));
};
