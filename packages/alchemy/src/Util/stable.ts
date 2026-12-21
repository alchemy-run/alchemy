import { isPlainObject } from "./data.ts";

/**
 * `value` with `null` turned into `undefined` at every depth, and object
 * members that end up `undefined` removed.
 */
export const normalizeNulls = <T>(value: T): T => {
  if (value === null) {
    return undefined as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => normalizeNulls(item)) as T;
  }
  if (isPlainObject(value)) {
    return Object.fromEntries(
      Object.entries(value)
        .map(([key, nested]) => [key, normalizeNulls(nested)])
        .filter(([, nested]) => nested !== undefined),
    ) as T;
  }
  return value;
};

/**
 * The order object keys are written in. A fixed locale keeps it the same on
 * every machine: a bare `localeCompare` follows the process locale, and some
 * locales order ASCII letters differently (Estonian puts `z` before `t`).
 */
const compareKeys = ([a]: readonly [string, unknown], [b]: readonly [string, unknown]) =>
  a.localeCompare(b, "en");

/**
 * `value` with the keys of every plain object sorted and its `undefined`
 * members removed, at every depth. Two values with the same content give
 * equal results however their keys were ordered. Arrays keep their order.
 */
export const stableValue = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map(stableValue);
  }
  if (isPlainObject(value)) {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, nested]) => nested !== undefined)
        .sort(compareKeys)
        .map(([key, nested]) => [key, stableValue(nested)]),
    );
  }
  return value;
};

/**
 * {@link stableValue} as a JSON string, with `null` members kept. Use it to
 * compare documents an API may return with its keys reordered.
 */
export const stableJson = (value: unknown): string => JSON.stringify(stableValue(value) ?? null);

/**
 * {@link stableJson} with `null` members dropped too, so an absent field and
 * a `null` one compare equal.
 */
export const stableStringify = (value: unknown) =>
  JSON.stringify(stableValue(normalizeNulls(value) ?? null));

/**
 * A JSON document, given as text or as a value, in {@link stableJson} form.
 * APIs often store documents (policies, schemas, event patterns) with keys
 * reordered or whitespace changed; compare this form instead. Text that
 * doesn't parse is returned unchanged, so a comparison still sees it change.
 */
export function stableJsonDocument(document: string | object): string;
export function stableJsonDocument(document: string | object | undefined): string | undefined;
export function stableJsonDocument(document: string | object | undefined): string | undefined {
  if (document === undefined) return undefined;
  if (typeof document !== "string") return stableJson(document);
  try {
    return stableJson(JSON.parse(document));
  } catch {
    return document;
  }
}

/**
 * {@link stableValue} that also drops what an API treats as unset: `null`,
 * empty strings, and arrays and objects left empty, at every depth. Values
 * that aren't JSON (functions, symbols, bigints) are dropped too. Returns
 * `undefined` when nothing is left.
 */
export const stablePrunedValue = (value: unknown): unknown => {
  if (value === undefined || value === null) return undefined;
  if (typeof value === "boolean" || typeof value === "number") return value;
  if (typeof value === "string") return value.length === 0 ? undefined : value;
  if (Array.isArray(value)) {
    const items = value.map(stablePrunedValue).filter((item) => item !== undefined);
    return items.length === 0 ? undefined : items;
  }
  if (typeof value === "object") {
    const entries = Object.entries(value)
      .map(([key, item]) => [key, stablePrunedValue(item)] as const)
      .filter(([, item]) => item !== undefined)
      .sort(compareKeys);
    return entries.length === 0 ? undefined : Object.fromEntries(entries);
  }
  return undefined;
};

/** {@link stablePrunedValue} as a JSON string (`"null"` when nothing is left). */
export const stablePrunedJson = (value: unknown): string =>
  JSON.stringify(stablePrunedValue(value) ?? null);
