import { tagRecord } from "alchemy/Tags";
import { unwrapRedacted } from "alchemy/Util/data";
import * as Redacted from "effect/Redacted";

/** Tags of a service whose model marks tag values sensitive. */
export type RedactedTags = Record<string, Redacted.Redacted<string>>;

/** Every value of a string map as a `Redacted`. */
export const redactValues = (
  values: Record<string, string>,
): Record<string, Redacted.Redacted<string>> =>
  Object.fromEntries(Object.entries(values).map(([key, value]) => [key, Redacted.make(value)]));

/** Plain tags, such as Alchemy's ownership tags, as {@link RedactedTags}. */
export const redactTagValues = (tags: Record<string, string>): RedactedTags => redactValues(tags);

/** The plain values of {@link RedactedTags}, for `diffTags`. */
export const revealTagValues = (
  tags: { [key: string]: Redacted.Redacted<string> | undefined } | undefined,
): Record<string, string> => tagRecord(unwrapRedacted(tags));
