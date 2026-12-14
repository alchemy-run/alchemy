import * as Redacted from "effect/Redacted";

/**
 * A secret as a resource prop holds it: a plain string, or already
 * `Redacted`. The distilled SDK takes and returns secrets as `Redacted`.
 */
export type SdkSecret = string | Redacted.Redacted<string>;

/** The secret as `Redacted`, whichever form the prop holds. */
export const toRedacted = (value: SdkSecret): Redacted.Redacted<string> =>
  typeof value === "string" ? Redacted.make(value) : value;

/** {@link toRedacted} that keeps `undefined`. */
export const toRedactedOptional = (
  value: SdkSecret | undefined,
): Redacted.Redacted<string> | undefined => (value === undefined ? undefined : toRedacted(value));

/** The secret's plain value, for an attribute or a comparison that holds a string. */
export const reveal = (value: SdkSecret): string =>
  typeof value === "string" ? value : Redacted.value(value);

/** {@link reveal} that keeps `undefined` and `null` as `undefined`. */
export const revealOptional = (value: SdkSecret | null | undefined): string | undefined =>
  value === undefined || value === null ? undefined : reveal(value);
