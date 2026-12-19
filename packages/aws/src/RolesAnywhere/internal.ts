import * as rolesanywhere from "@distilled.cloud/aws/rolesanywhere";
import { diffTags } from "alchemy/Tags";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { type RedactedTags, revealTagValues } from "../internal/RedactedTags.ts";

/**
 * Convert a RolesAnywhere wire tag list (`{ key, value }[]`, both `Redacted`
 * because the model marks tags sensitive) into a plain record.
 */
export const toTagRecord = (
  tags: ReadonlyArray<rolesanywhere.Tag> | undefined,
): Record<string, string> =>
  Object.fromEntries((tags ?? []).map((t) => [Redacted.value(t.key), Redacted.value(t.value)]));

/**
 * Convert a desired tag record into the RolesAnywhere wire tag list for
 * create/import calls.
 */
export const toWireTags = (tags: RedactedTags): rolesanywhere.Tag[] =>
  Object.entries(tags).map(([key, value]) => ({ key: Redacted.make(key), value }));

/**
 * Read the observed tags of a RolesAnywhere resource. Tag reads are
 * best-effort — a failure (e.g. a race with deletion) reports no tags.
 */
export const readRolesAnywhereTags = Effect.fn(function* (arn: string) {
  const response = yield* rolesanywhere
    .listTagsForResource({ resourceArn: arn })
    .pipe(Effect.orElseSucceed(() => undefined));
  return toTagRecord(response?.tags);
});

/**
 * Sync tags on a RolesAnywhere resource: diff the OBSERVED cloud tags against
 * the desired set and apply only the delta.
 */
export const syncRolesAnywhereTags = Effect.fn(function* (arn: string, desiredTags: RedactedTags) {
  const observedTags = yield* readRolesAnywhereTags(arn);
  const { removed, upsert } = diffTags(observedTags, revealTagValues(desiredTags));
  if (upsert.length > 0) {
    yield* rolesanywhere.tagResource({
      resourceArn: arn,
      tags: upsert.map((t) => ({ key: Redacted.make(t.Key), value: Redacted.make(t.Value) })),
    });
  }
  if (removed.length > 0) {
    yield* rolesanywhere.untagResource({
      resourceArn: arn,
      tagKeys: removed.map((key) => Redacted.make(key)),
    });
  }
});
