/**
 * What changed between two JSON values, small enough to keep in place of the
 * second: a view stores its state after every entry it emits, and most
 * entries change little of it.
 *
 * @internal
 */
import * as Predicate from "effect/Predicate";
import { sameJson } from "./Rows.ts";

/**
 * How one value becomes the next:
 *
 * - `0`: it doesn't change;
 * - `["=", value]`: it is replaced;
 * - `["e", field]`: it becomes a field of the event that changed it;
 * - `["o", changes, removed]`: some of an object's fields change;
 * - `["a", from, count, items]`: `count` items of an array from `from` give way to `items`;
 * - `["i", index, change]`: one item of an array changes;
 * - `["s", from, count, text]`: as `a`, for text.
 */
export type Delta =
  | 0
  | readonly ["=", unknown]
  | readonly ["e", string]
  | readonly ["o", Readonly<Record<string, Delta>>, ReadonlyArray<string>]
  | readonly ["a", number, number, ReadonlyArray<unknown>]
  | readonly ["i", number, Delta]
  | readonly ["s", number, number, string];

/** Text shorter than this is replaced whole: a splice would be no shorter. */
const TEXT = 64;

/** Whether cutting `text` at `at` would part the two halves of one character. */
const splits = (text: string, at: number) => {
  const unit = text.charCodeAt(at);
  return at > 0 && at < text.length && unit >= 0xdc00 && unit <= 0xdfff;
};

/** The items two lists share at their starts and, past those, at their ends. */
const shared = (
  a: number,
  b: number,
  same: (i: number, j: number) => boolean,
): readonly [start: number, end: number] => {
  const least = Math.min(a, b);
  let start = 0;
  while (start < least && same(start, start)) start += 1;
  let end = 0;
  while (end < least - start && same(a - 1 - end, b - 1 - end)) end += 1;
  return [start, end];
};

const between = (before: unknown, after: unknown, event: Record<string, unknown>): Delta => {
  if (sameJson(before, after)) return 0;
  if (typeof before === "string" && typeof after === "string") {
    if (after.length >= TEXT) {
      for (const [field, value] of Object.entries(event)) if (value === after) return ["e", field];
      let [start, end] = shared(
        before.length,
        after.length,
        (i, j) => before.charCodeAt(i) === after.charCodeAt(j),
      );
      while (splits(before, start) || splits(after, start)) start -= 1;
      while (end > 0 && (splits(before, before.length - end) || splits(after, after.length - end)))
        end -= 1;
      if (start + end >= TEXT)
        return ["s", start, before.length - start - end, after.slice(start, after.length - end)];
    }
    return ["=", after];
  }
  if (Array.isArray(before) && Array.isArray(after)) {
    const [start, end] = shared(before.length, after.length, (i, j) =>
      sameJson(before[i], after[j]),
    );
    const count = before.length - start - end;
    const items = after.slice(start, after.length - end);
    if (count === 1 && items.length === 1)
      return ["i", start, between(before[start], items[0], event)];
    return start + end === 0 ? ["=", after] : ["a", start, count, items];
  }
  if (
    Predicate.isObject(before) &&
    Predicate.isObject(after) &&
    !Array.isArray(before) &&
    !Array.isArray(after)
  ) {
    for (const [field, value] of Object.entries(event))
      if (Predicate.isObject(value) && sameJson(value, after)) return ["e", field];
    const changes: Record<string, Delta> = {};
    for (const [field, value] of Object.entries(after)) {
      const change = Object.hasOwn(before, field)
        ? between(before[field], value, event)
        : between(undefined, value, event);
      if (change !== 0) changes[field] = change;
    }
    return ["o", changes, Object.keys(before).filter((field) => !Object.hasOwn(after, field))];
  }
  if (typeof after === "string" && after.length >= TEXT) {
    for (const [field, value] of Object.entries(event)) if (value === after) return ["e", field];
  }
  return ["=", after];
};

/** The value `delta` was made from, given the value before it and the same event. */
export const applyDelta = (before: unknown, delta: Delta, event: unknown): unknown => {
  if (delta === 0) return before;
  switch (delta[0]) {
    case "=":
      return delta[1];
    case "e":
      return (event as Record<string, unknown>)[delta[1]];
    case "o": {
      const [, changes, removed] = delta;
      const next: Record<string, unknown> = {};
      for (const [field, value] of Object.entries(before as Record<string, unknown>)) {
        if (!removed.includes(field)) next[field] = value;
      }
      for (const [field, change] of Object.entries(changes)) {
        next[field] = applyDelta(next[field], change, event);
      }
      return next;
    }
    case "a": {
      const [, from, count, items] = delta;
      const list = before as ReadonlyArray<unknown>;
      return [...list.slice(0, from), ...items, ...list.slice(from + count)];
    }
    case "i": {
      const list = [...(before as ReadonlyArray<unknown>)];
      list[delta[1]] = applyDelta(list[delta[1]], delta[2], event);
      return list;
    }
    case "s": {
      const [, from, count, text] = delta;
      const whole = before as string;
      return whole.slice(0, from) + text + whole.slice(from + count);
    }
  }
};

/**
 * What changed from `before` to `after` for `event`; `undefined` when it
 * would not give back `after` exactly as it is, its fields in their order.
 */
export const deltaOf = (before: unknown, after: unknown, event: unknown): Delta | undefined => {
  const delta = between(before, after, Predicate.isObject(event) ? event : {});
  return sameJson(applyDelta(before, delta, event), after) ? delta : undefined;
};
