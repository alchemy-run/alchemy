import * as schemas from "@distilled.cloud/aws/schemas";
import { createInternalTags, diffTags, tagRecord } from "alchemy/Tags";
import * as Effect from "effect/Effect";

/**
 * Reads the observed tag map for an EventBridge Schemas resource ARN. A
 * missing resource yields `{}` so callers treat it as "no tags observed".
 */
export const readSchemasTags = Effect.fn(function* (resourceArn: string) {
  const { Tags } = yield* schemas.listTagsForResource({ ResourceArn: resourceArn }).pipe(
    Effect.catchTag("NotFoundException", () =>
      Effect.succeed({
        Tags: {} as Record<string, string | undefined>,
      }),
    ),
  );
  return tagRecord(Tags);
});

/**
 * Reconciles the tags on a Schemas resource to `{ ...user, ...internal }`,
 * diffing against the OBSERVED cloud tags (so adoption converges). Applies
 * only the delta: `tagResource` for upserts, `untagResource` for removals.
 */
export const syncSchemasTags = Effect.fn(function* (
  resourceArn: string,
  id: string,
  userTags: Record<string, string> | undefined,
) {
  const internalTags = yield* createInternalTags(id);
  const desired = { ...userTags, ...internalTags };
  const observed = yield* readSchemasTags(resourceArn);
  const { upsert, removed } = diffTags(observed, desired);
  if (upsert.length > 0) {
    yield* schemas.tagResource({
      ResourceArn: resourceArn,
      Tags: Object.fromEntries(upsert.map((t) => [t.Key, t.Value])),
    });
  }
  if (removed.length > 0) {
    yield* schemas.untagResource({
      ResourceArn: resourceArn,
      TagKeys: removed,
    });
  }
});
