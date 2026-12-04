import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

/** An object of a state row, such as its `attr` or `props`. Its fields depend on the resource type. */
export type JsonRecord = Readonly<Record<string, unknown>>;

const isRecord = Schema.is(Schema.Record(Schema.String, Schema.Unknown));

/** `value` when it is an object other than an array, else an empty object, so a field reads as absent. */
export const asRecord = (value: unknown): JsonRecord =>
  isRecord(value) && !Array.isArray(value) ? value : {};

export const readString = (record: JsonRecord, key: string) => {
  const value = record[key];
  return typeof value === "string" ? value : undefined;
};

/** The items of `value` when it is an array, else none. */
export const list = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);

export const strings = (value: unknown) => list(value).filter((item) => typeof item === "string");

/** The text that a secret value of the state becomes when a reader replaces it. */
export const REDACTED = "__redacted__";

/**
 * The keys of an object that holds a secret value. Alchemy's `encodeState` writes a `Redacted` value
 * as `{ "__redacted__": <value> }`; `@alchemy/Secret` marks a secret in the same way. With a
 * `StateEncryption`, Alchemy stores a secret as `{ "__sealed__": <ciphertext> }`. Both are in
 * `alchemy/State`: `StateEncoding.ts` and `StateEncryption.ts`.
 */
const SECRET_MARKERS = [REDACTED, "@alchemy/Secret", "__sealed__"];

/**
 * A secret value of the state in each form a reader gives it: an Effect `Redacted` from Alchemy's
 * State service, the text `REDACTED`, and an object with a key of `SECRET_MARKERS`.
 */
export const isSecretValue = (value: unknown) =>
  Redacted.isRedacted(value) ||
  value === REDACTED ||
  (typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    SECRET_MARKERS.some((marker) => marker in value));

/**
 * `value` as an http or https URL; null for any other value, and for a URL with a user name,
 * password, query or fragment, which can carry a token.
 */
export function safeUrl(value: unknown): string | null {
  if (
    typeof value !== "string" ||
    value.includes("?") ||
    value.includes("#") ||
    !URL.canParse(value)
  ) {
    return null;
  }
  const url = new URL(value);
  if (
    (url.protocol !== "https:" && url.protocol !== "http:") ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    return null;
  }
  return `${url.origin}${url.pathname === "/" && !value.endsWith("/") ? "" : url.pathname}`;
}
