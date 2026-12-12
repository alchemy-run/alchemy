import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";

const canonical = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(canonical)
    : value !== null && typeof value === "object"
      ? Object.fromEntries(
          Object.entries(value)
            .filter(([, v]) => v !== undefined)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([k, v]) => [k, canonical(v)]),
        )
      : value;

const same = (a: unknown, b: unknown) =>
  JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));

/**
 * Read `read` until it returns `expected` (deep equality), at most about six
 * seconds, and return the last value read, for the caller to assert on.
 * Some Management API reads (Guardian's settings) can lag a write by a
 * few seconds, so an out-of-band check right after a deploy may see the
 * value from before it.
 */
export const settled = <A, E, R>(read: Effect.Effect<A, E, R>, expected: unknown) =>
  read.pipe(
    Effect.repeat({
      schedule: Schedule.spaced("500 millis"),
      until: (value) => same(value, expected),
      times: 12,
    }),
  );
