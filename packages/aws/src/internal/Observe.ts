import { isPlainObject } from "alchemy/Util/data";
import { normalizeNulls, stableValue } from "alchemy/Util/stable";
/**
 * Helpers for the observed-attribute projections `read` and `reconcile`
 * share, so `alchemy drift` compares like with like.
 */

/**
 * A value made safe to persist and compare as plain JSON: byte arrays
 * become base64 strings, `null` becomes `undefined`, and the keys of every
 * object are sorted. Use it on SDK response structures stored in observed
 * attributes.
 */
export const plainJson = <T>(value: T): T => toPlain(value) as T;

/**
 * {@link plainJson} for a value that holds byte arrays or dates: the result
 * is typed as what is stored, with those as strings.
 */
export const plainJsonOf = <T>(value: T): PlainJson<T> => toPlain(value) as PlainJson<T>;

/**
 * What {@link plainJson} stores for a value of type `T`: the same shape, with
 * byte arrays and dates as strings and `null` as `undefined`.
 */
export type PlainJson<T> = T extends Uint8Array | Date
  ? string
  : T extends null
    ? undefined
    : T extends ReadonlyArray<infer Item>
      ? PlainJson<Item>[]
      : T extends object
        ? { [Key in keyof T]: PlainJson<T[Key]> }
        : T;

/** `value` with its byte arrays as base64 strings and its dates as ISO strings. */
const bytesAndDatesAsStrings = (value: unknown): unknown => {
  if (value instanceof Uint8Array) return Buffer.from(value).toString("base64");
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(bytesAndDatesAsStrings);
  if (isPlainObject(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, nested]) => [key, bytesAndDatesAsStrings(nested)]),
    );
  }
  return value;
};

const toPlain = (value: unknown): unknown =>
  stableValue(normalizeNulls(bytesAndDatesAsStrings(value)));

/**
 * A tag list whose `Key`/`Value` are optional on the wire (EC2, ELBv2, …)
 * as a record. Entries without a key are dropped.
 */
export const tagListRecord = (
  tags: ReadonlyArray<{ Key?: string; Value?: string }> | undefined,
): Record<string, string> =>
  Object.fromEntries(
    (tags ?? []).flatMap((tag) => (tag.Key === undefined ? [] : [[tag.Key, tag.Value ?? ""]])),
  );
