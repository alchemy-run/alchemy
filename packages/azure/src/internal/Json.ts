import { createHash } from "node:crypto";
import * as Redacted from "effect/Redacted";

/**
 * A secret's stand-in for comparisons: a hash of its value, so two secrets
 * compare equal exactly when their values are, and the value itself never
 * appears in the result. (A bare `Redacted` serializes as `{}`, which makes
 * every secret look the same.)
 */
const redactedMarker = (value: Redacted.Redacted<unknown>) =>
  `redacted:sha256:${createHash("sha256")
    .update(String(Redacted.value(value)))
    .digest("hex")}`;

/**
 * `value` with object keys sorted, `undefined` and `null` members dropped, and
 * `Redacted` values replaced by a hash of their content, so two values with
 * the same content compare equal however their keys were ordered.
 */
export const canonical = (value: unknown): unknown => {
  if (Redacted.isRedacted(value)) return redactedMarker(value);
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value as Record<string, unknown>)
        // ARM reports unset fields as `null`; treat them as absent.
        .filter((key) => (value as Record<string, unknown>)[key] != null)
        .sort()
        .map((key) => [key, canonical((value as Record<string, unknown>)[key])]),
    );
  }
  return value;
};

/** {@link canonical} as a JSON string (`"undefined"` for `undefined`). */
export const canonicalJson = (value: unknown): string =>
  JSON.stringify(canonical(value)) ?? "undefined";

/** Whether two values have the same {@link canonicalJson}. */
export const sameJson = (a: unknown, b: unknown): boolean => canonicalJson(a) === canonicalJson(b);
