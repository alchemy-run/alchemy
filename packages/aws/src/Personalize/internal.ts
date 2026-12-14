import * as personalize from "@distilled.cloud/aws/personalize";
import { diffTags } from "alchemy/Tags";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { type RedactedTags, revealTagValues } from "../internal/RedactedTags.ts";

/**
 * Coerce a Personalize wire tag list (`{ tagKey, tagValue }[]`, both
 * `Redacted` because the model marks tags sensitive) into a plain
 * `Record<string, string>`.
 */
export const toTagRecord = (tags: personalize.Tag[] | undefined): Record<string, string> =>
  Object.fromEntries(
    (tags ?? []).map((t) => [Redacted.value(t.tagKey), Redacted.value(t.tagValue)] as const),
  );

/** A desired tag record as the Personalize wire tag list. */
export const toWireTags = (tags: RedactedTags): personalize.Tag[] =>
  Object.entries(tags).map(([tagKey, tagValue]) => ({ tagKey: Redacted.make(tagKey), tagValue }));

/**
 * Read the observed tags of a Personalize resource by ARN. Tag reads are
 * best-effort — a failure (e.g. a race with deletion) reports no tags.
 */
export const readPersonalizeTags = Effect.fn(function* (arn: string) {
  const response = yield* personalize
    .listTagsForResource({ resourceArn: arn })
    .pipe(Effect.orElseSucceed(() => undefined));
  return toTagRecord(response?.tags);
});

/**
 * Sync tags on a Personalize resource: diff the OBSERVED cloud tags against
 * the desired set and apply only the delta.
 */
export const syncPersonalizeTags = Effect.fn(function* (arn: string, desiredTags: RedactedTags) {
  const observedTags = yield* readPersonalizeTags(arn);
  const { removed, upsert } = diffTags(observedTags, revealTagValues(desiredTags));
  if (upsert.length > 0) {
    yield* personalize.tagResource({
      resourceArn: arn,
      tags: upsert.map((t) => ({
        tagKey: Redacted.make(t.Key),
        tagValue: Redacted.make(t.Value),
      })),
    });
  }
  if (removed.length > 0) {
    yield* personalize.untagResource({
      resourceArn: arn,
      tagKeys: removed.map((key) => Redacted.make(key)),
    });
  }
});
