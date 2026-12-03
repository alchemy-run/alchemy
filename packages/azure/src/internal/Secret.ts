import * as Redacted from "effect/Redacted";

/**
 * A secret from a distilled response, which types secret fields as
 * `string | Redacted<string>`, as a `Redacted`.
 */
export function secret(value: string | Redacted.Redacted<string>): Redacted.Redacted<string>;
export function secret(
  value: string | Redacted.Redacted<string> | undefined,
): Redacted.Redacted<string> | undefined;
export function secret(
  value: string | Redacted.Redacted<string> | undefined,
): Redacted.Redacted<string> | undefined {
  return value === undefined
    ? undefined
    : Redacted.isRedacted(value)
      ? value
      : Redacted.make(value);
}

/**
 * The plain text of a field distilled marks secret but Alchemy exposes as a
 * string, such as a domain validation token that goes into a DNS record.
 */
export function reveal(value: string | Redacted.Redacted<string>): string;
export function reveal(value: string | Redacted.Redacted<string> | undefined): string | undefined;
export function reveal(value: string | Redacted.Redacted<string> | undefined): string | undefined {
  return value === undefined
    ? undefined
    : Redacted.isRedacted(value)
      ? Redacted.value(value)
      : value;
}
