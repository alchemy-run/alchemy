import * as cloudextensions from "@distilled.cloud/aws/cloudextensions";
import { diffTags } from "alchemy/Tags";
import * as Effect from "effect/Effect";

/** Drop undefined values from a Cloud Extensions tag map. */
export const toTagRecord = (
  tags: { [key: string]: string | undefined } | undefined,
): Record<string, string> =>
  Object.fromEntries(
    Object.entries(tags ?? {}).filter((entry): entry is [string, string] => entry[1] !== undefined),
  );

/**
 * Read the observed tags of a profile or profile entry. A resource deleted
 * between the read and the tag read reports no tags.
 */
export const readCloudExtensionsTags = Effect.fn(function* (arn: string) {
  const response = yield* cloudextensions
    .listTagsForResource({ resourceArn: arn })
    .pipe(Effect.catchTag("ResourceNotFoundException", () => Effect.undefined));
  return toTagRecord(response?.tags);
});

/**
 * Sync tags on a profile or profile entry: diff the OBSERVED cloud tags
 * against the desired set and apply only the delta.
 */
export const syncCloudExtensionsTags = Effect.fn(function* (
  arn: string,
  desiredTags: Record<string, string>,
) {
  const observedTags = yield* readCloudExtensionsTags(arn);
  const { removed, upsert } = diffTags(observedTags, desiredTags);
  if (upsert.length > 0) {
    yield* cloudextensions.tagResource({
      resourceArn: arn,
      tags: Object.fromEntries(upsert.map((t) => [t.Key, t.Value])),
    });
  }
  if (removed.length > 0) {
    yield* cloudextensions.untagResource({ resourceArn: arn, tagKeys: removed });
  }
});
