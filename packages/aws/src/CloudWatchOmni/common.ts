import * as cloudwatch from "@distilled.cloud/aws/cloudwatch";
import * as omni from "@distilled.cloud/aws/cloudwatchomni";
import { diffTags } from "alchemy/Tags";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

/**
 * Shared scaffolding for CloudWatch Omni resources. NOT exported from
 * `index.ts`.
 *
 * CloudWatch Omni has no tagging operations of its own: its resources are
 * tagged through CloudWatch's `TagResource`, `UntagResource` and
 * `ListTagsForResource`, by ARN.
 */

/** Read a resource's tags from the cloud; a missing resource has none. */
export const observedTags = (resourceArn: string) =>
  cloudwatch.listTagsForResource({ ResourceARN: resourceArn }).pipe(
    Effect.map((r) =>
      Object.fromEntries((r.Tags ?? []).map((tag) => [tag.Key, tag.Value] as const)),
    ),
    Effect.catchTag("ResourceNotFoundException", () =>
      Effect.succeed({} as Record<string, string>),
    ),
  );

/** Converge a resource's tags to `desired`, diffing against observed tags. */
export const syncTags = Effect.fn(function* (resourceArn: string, desired: Record<string, string>) {
  const { upsert, removed } = diffTags(yield* observedTags(resourceArn), desired);
  if (upsert.length > 0) {
    yield* cloudwatch.tagResource({ ResourceARN: resourceArn, Tags: upsert });
  }
  if (removed.length > 0) {
    yield* cloudwatch.untagResource({ ResourceARN: resourceArn, TagKeys: removed });
  }
});

/** The account's space with this ID, from the listing; `undefined` when there is none. */
export const findSpace = (spaceId: string) =>
  omni.listSpaces.items({}).pipe(
    Stream.filter((summary) => summary.spaceId === spaceId),
    Stream.runHead,
    Effect.map((found) => (found._tag === "Some" ? found.value : undefined)),
    Effect.catchTag("ResourceNotFoundException", () => Effect.undefined),
  );

/**
 * Run an operation inside a space, answering `undefined` when the space no
 * longer exists.
 *
 * Access inside a space is decided by the caller's grant in it, so every
 * operation on a space that is gone fails with `AccessDeniedException`
 * ("Authorization failed"), the same error as a real denial. The account's
 * space listing tells the two apart: the denial is only read as "gone" when
 * the space is not listed.
 */
export const unlessSpaceGone = <A, E extends { readonly _tag: string }, R>(
  spaceId: string,
  effect: Effect.Effect<A, E, R>,
) =>
  effect.pipe(
    Effect.catchIf(
      (e): e is Extract<E, { readonly _tag: "AccessDeniedException" }> =>
        e._tag === "AccessDeniedException",
      (denied) =>
        findSpace(spaceId).pipe(
          Effect.flatMap((space) =>
            space === undefined ? Effect.succeed(undefined) : Effect.fail(denied),
          ),
        ),
    ),
  );
