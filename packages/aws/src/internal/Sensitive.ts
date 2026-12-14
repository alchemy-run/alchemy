import * as Redacted from "effect/Redacted";

/**
 * The AWS SDK types every member its Smithy model marks `sensitive` as
 * `Redacted`, in requests and responses. Some of those members are personal
 * data rather than secrets (an account's contact name, a Cognito username),
 * and Alchemy keeps them plain strings in its props and attributes. These
 * helpers wrap such a value where it goes into the SDK and reveal it where it
 * comes back, keeping `undefined`.
 */
export const redactOptional = <A>(value: A | undefined): Redacted.Redacted<A> | undefined =>
  value === undefined ? undefined : Redacted.make(value);

/** {@link redactOptional} in reverse: the plain value, for an attribute or a comparison. */
export const revealOptional = <A>(value: Redacted.Redacted<A> | undefined): A | undefined =>
  value === undefined ? undefined : Redacted.value(value);

/** {@link redactOptional} for each value of a map (environment variables, tags). */
export function redactValues<A>(
  record: Readonly<Record<string, A>>,
): Record<string, Redacted.Redacted<A>>;
export function redactValues<A>(
  record: Readonly<Record<string, A>> | undefined,
): Record<string, Redacted.Redacted<A>> | undefined;
export function redactValues<A>(
  record: Readonly<Record<string, A>> | undefined,
): Record<string, Redacted.Redacted<A>> | undefined {
  return record === undefined
    ? undefined
    : Object.fromEntries(Object.entries(record).map(([key, value]) => [key, Redacted.make(value)]));
}

/** {@link redactValues} in reverse; drops a key whose value is `undefined`. */
export const revealValues = <A>(
  record: { readonly [key: string]: Redacted.Redacted<A> | undefined } | undefined,
): Record<string, A> | undefined =>
  record === undefined
    ? undefined
    : Object.fromEntries(
        Object.entries(record).flatMap(([key, value]) =>
          value === undefined ? [] : [[key, Redacted.value(value)]],
        ),
      );

/** A prop that takes a secret as a plain string or as `Redacted`, as the SDK takes it. */
export const asRedacted = (value: string | Redacted.Redacted<string>): Redacted.Redacted<string> =>
  typeof value === "string" ? Redacted.make(value) : value;

/** {@link asRedacted} in reverse: the plain value of such a prop. */
export const reveal = (value: string | Redacted.Redacted<string>): string =>
  typeof value === "string" ? value : Redacted.value(value);

/** {@link asRedacted} that keeps `undefined`. */
export const asRedactedOptional = (
  value: string | Redacted.Redacted<string> | undefined,
): Redacted.Redacted<string> | undefined => (value === undefined ? undefined : asRedacted(value));

/** {@link asRedacted} for each value of a map. */
export const asRedactedValues = (
  record: Readonly<Record<string, string | Redacted.Redacted<string>>> | undefined,
): Record<string, Redacted.Redacted<string>> | undefined =>
  record === undefined
    ? undefined
    : Object.fromEntries(Object.entries(record).map(([key, value]) => [key, asRedacted(value)]));
