import * as Redacted from "effect/Redacted";

/** `T` with every `bigint` in it, at any depth, as a decimal string. */
export type Int64Strings<T> = T extends bigint
  ? string
  : T extends
        | string
        | number
        | boolean
        | null
        | undefined
        | Redacted.Redacted<any>
        | Uint8Array
        | Date
        | ((...args: never) => unknown)
    ? T
    : T extends object
      ? { [K in keyof T]: Int64Strings<T[K]> }
      : T;

/**
 * A value read from the Google SDK, with its 64-bit integers as decimal
 * strings: the form this package's attributes, state and comparisons use.
 */
export const int64Strings = <T>(value: T): Int64Strings<T> => strings(value) as Int64Strings<T>;

const strings = (value: unknown): unknown => {
  if (typeof value === "bigint") return String(value);
  if (Array.isArray(value)) return value.map(strings);
  if (value === null || typeof value !== "object" || Redacted.isRedacted(value)) return value;
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return value;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, strings(v)]));
};

/**
 * The reverse, for a request. The SDK sends a decimal string as it is, so
 * the server validates what the caller wrote.
 */
export const int64Input = <T>(value: NoInfer<Int64Strings<T>>): T => value as T;
