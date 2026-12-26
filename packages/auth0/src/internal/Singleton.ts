import { sameValue } from "./Compare.ts";

/**
 * Capture and restore for tenant singletons (settings that always exist, so
 * a stack never creates or deletes them, it only changes them).
 *
 * The values a singleton observed before the stack first set each field,
 * keyed by Management API field name. `null` stands for a field the API did
 * not return. For an object field the API returned, the entry holds one
 * sub-field per sub-field the stack sets, so restoring it never writes
 * sub-fields the stack left alone.
 */
export type Captured = Record<string, unknown>;

/** The value that clears a field (`"friendly_name"`) or sub-field (`"colors.primary"`). */
export type Unset = (path: string) => unknown;

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/**
 * `captured` extended with the fields (and sub-fields of object fields)
 * `desired` sets for the first time, read from `observed`. A field captured
 * earlier keeps its first value.
 */
export const captureFields = (
  captured: Captured | undefined,
  desired: Record<string, unknown>,
  observed: Record<string, unknown>,
): Captured => {
  const next: Captured = { ...captured };
  for (const [key, value] of Object.entries(desired)) {
    if (value === undefined) continue;
    const current = observed[key];
    if (isPlainObject(value)) {
      const previous = next[key];
      // An object field the API did not return is captured whole as `null`,
      // so restoring it clears the field rather than leaving `{}`.
      if (previous === null) continue;
      if (previous === undefined && (current === undefined || current === null)) {
        next[key] = null;
        continue;
      }
      const sub: Record<string, unknown> = isPlainObject(previous) ? { ...previous } : {};
      for (const [subKey, subValue] of Object.entries(value)) {
        if (subValue === undefined || subKey in sub) continue;
        sub[subKey] = isPlainObject(current) ? (current[subKey] ?? null) : null;
      }
      next[key] = sub;
    } else if (!(key in next)) {
      next[key] = current ?? null;
    }
  }
  return next;
};

/**
 * Split `captured` into what the stack still manages and what it released:
 * the fields (and sub-fields) `desired` no longer sets, to be written back.
 */
export const releaseFields = (
  captured: Captured,
  desired: Record<string, unknown>,
): { kept: Captured; released: Captured } => {
  const kept: Captured = {};
  const released: Captured = {};
  for (const [key, value] of Object.entries(captured)) {
    const want = desired[key];
    if (want === undefined) {
      released[key] = value;
    } else if (isPlainObject(value) && isPlainObject(want)) {
      const keep: Record<string, unknown> = {};
      const release: Record<string, unknown> = {};
      for (const [subKey, subValue] of Object.entries(value)) {
        if (want[subKey] === undefined) release[subKey] = subValue;
        else keep[subKey] = subValue;
      }
      kept[key] = keep;
      if (Object.keys(release).length > 0) released[key] = release;
    } else {
      kept[key] = value;
    }
  }
  return { kept, released };
};

/**
 * The body that writes `captured` back. A field the API did not return is
 * written as `unset(path)`, or left as it is when that is `undefined`
 * (Auth0 can't clear every field).
 */
export const restoreBody = (captured: Captured, unset: Unset): Record<string, unknown> => {
  const body: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(captured)) {
    if (isPlainObject(value)) {
      const sub: Record<string, unknown> = {};
      for (const [subKey, subValue] of Object.entries(value)) {
        const restored = subValue === null ? unset(`${key}.${subKey}`) : subValue;
        if (restored !== undefined) sub[subKey] = restored;
      }
      if (Object.keys(sub).length > 0) body[key] = sub;
    } else {
      const restored = value === null ? unset(key) : value;
      if (restored !== undefined) body[key] = restored;
    }
  }
  return body;
};

/** The fields of `desired` whose observed value differs. */
export const changedFields = (
  observed: Record<string, unknown>,
  desired: Record<string, unknown>,
): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(desired).filter(
      ([key, value]) => value !== undefined && !sameValue(observed[key], value),
    ),
  );

/**
 * Bodies merged into one, later ones winning; object fields are merged one
 * level deep, so a restored sub-field and a desired sub-field of the same
 * field are both sent.
 */
export const mergeBodies = (...bodies: Record<string, unknown>[]): Record<string, unknown> => {
  const merged: Record<string, unknown> = {};
  for (const body of bodies) {
    for (const [key, value] of Object.entries(body)) {
      const previous = merged[key];
      merged[key] =
        isPlainObject(previous) && isPlainObject(value) ? { ...previous, ...value } : value;
    }
  }
  return merged;
};

/** Whether a body holds at least one field. */
export const hasFields = (body: Record<string, unknown>): boolean => Object.keys(body).length > 0;
