import { unwrapRedacted } from "alchemy/Util/data";
import * as Redacted from "effect/Redacted";

/** Tags of a service whose model marks tag values sensitive. */
export type RedactedTags = Record<string, Redacted.Redacted<string>>;

/** Plain tags, such as Alchemy's ownership tags, as {@link RedactedTags}. */
export const redactTagValues = (tags: Record<string, string>): RedactedTags =>
  Object.fromEntries(Object.entries(tags).map(([key, value]) => [key, Redacted.make(value)]));

/** The plain values of {@link RedactedTags}, for `diffTags`. */
export const revealTagValues = (tags: RedactedTags): Record<string, string> => unwrapRedacted(tags);
