/**
 * The Claude API names fields in snake_case; Alchemy props are camelCase.
 * `Camelize` derives the prop type from the SDK's request type, and
 * `toWire` converts a value back at the API boundary.
 *
 * Maps whose keys belong to the user are left alone: `metadata` (and
 * anything under it), and a custom tool's `inputSchema`, which is a JSON
 * Schema document.
 */
import * as Redacted from "effect/Redacted";

type CamelKey<S> = S extends `${infer Head}_${infer Tail}`
  ? `${Head}${Capitalize<CamelKey<Tail>>}`
  : S;

/** Keys whose value is the user's own map: renamed, never descended into. */
type OpaqueKey = "metadata" | "input_schema";

export type Camelize<T> =
  T extends Redacted.Redacted<infer A>
    ? Redacted.Redacted<A>
    : T extends ReadonlyArray<infer Item>
      ? Array<Camelize<Item>>
      : T extends object
        ? {
            [K in keyof T as K extends string ? CamelKey<K> : K]: K extends OpaqueKey
              ? T[K]
              : Camelize<T[K]>;
          }
        : T;

const OPAQUE = new Set(["metadata", "input_schema"]);

const snakeKey = (key: string) => key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);

/** A camelCase props value in the API's snake_case. `Redacted` values pass through. */
export const toWire = (value: unknown): unknown => {
  if (value === null || value === undefined || typeof value !== "object") return value;
  if (Redacted.isRedacted(value)) return value;
  if (Array.isArray(value)) return value.map(toWire);
  const wire: Record<string, unknown> = {};
  for (const [key, member] of Object.entries(value)) {
    if (member === undefined) continue;
    const name = snakeKey(key);
    wire[name] = OPAQUE.has(name) ? member : toWire(member);
  }
  return wire;
};

/** A props value with every `Redacted` revealed, for comparing two of them. */
export const revealed = (value: unknown): unknown => {
  if (value === null || value === undefined || typeof value !== "object") return value;
  if (Redacted.isRedacted(value)) return Redacted.value(value);
  if (Array.isArray(value)) return value.map(revealed);
  return Object.fromEntries(Object.entries(value).map(([key, member]) => [key, revealed(member)]));
};
