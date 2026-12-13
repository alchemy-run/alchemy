import { isPlainObject } from "./data.ts";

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

export const stableValue = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map(stableValue);
  }
  if (isPlainObject(value)) {
    const keys = Object.keys(value);
    if (keys.length === 0) return value;
    if (keys.length === 1) {
      const key = keys[0]!;
      const nested = (value as Record<string, unknown>)[key];
      const stable = stableValue(nested);
      return stable === nested ? value : { [key]: stable };
    }
    keys.sort((a, b) => a.localeCompare(b));
    const out: Record<string, unknown> = {};
    const record = value as Record<string, unknown>;
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i]!;
      out[key] = stableValue(record[key]);
    }
    return out;
  }
  return value;
};

export const stableStringify = (value: unknown) =>
  JSON.stringify(stableValue(normalizeNulls(value) ?? null));
