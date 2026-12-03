import { Region as AwsRegion } from "@distilled.cloud/aws/Region";
import * as workspaces from "@distilled.cloud/aws/workspaces";
import { createInternalTags, diffTags, hasAlchemyTags } from "alchemy/Tags";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import { AWSEnvironment } from "../Environment.ts";
import type { RegionID } from "../Region.ts";

/**
 * Raised when an agentic WorkSpaces resource with the requested name already
 * exists in the account and is not owned by this stack. Names are unique per
 * resource type and account, so the resource can't be created beside it.
 */
export class AgenticResourceNameTaken extends Data.TaggedError("AgenticResourceNameTaken")<{
  message: string;
  /** The ID of the resource that holds the name. */
  resourceId: string | undefined;
}> {}

/** Run WorkSpaces calls in `region`, or the ambient region when omitted. */
export const inRegion =
  (region: string | undefined) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    region === undefined
      ? effect
      : effect.pipe(Effect.provideService(AwsRegion, Effect.succeed(region as RegionID)));

/** The region a resource lives in: the one asked for, else the stack's. */
export const regionOf = Effect.fn(function* (region: string | undefined) {
  return region ?? (yield* AWSEnvironment.current).region;
});

/** The plain text of a body prop that may be wrapped in `Redacted`. */
export const bodyText = (body: string | Redacted.Redacted<string>): string =>
  Redacted.isRedacted(body) ? Redacted.value(body) : body;

/** Whether two optional bodies carry the same text. */
export const sameBody = (
  a: string | Redacted.Redacted<string> | undefined,
  b: string | Redacted.Redacted<string> | undefined,
): boolean =>
  (a === undefined ? undefined : bodyText(a)) === (b === undefined ? undefined : bodyText(b));

/** The JSON text of a policy given as a document or as a JSON string. */
export const policyText = (policy: object | string): string =>
  typeof policy === "string" ? policy : JSON.stringify(policy);

/** A policy's JSON with object keys sorted, so key order and spacing don't count. */
const canonicalPolicy = (policy: object | string): string => {
  const sortKeys = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(sortKeys)
      : typeof value === "object" && value !== null
        ? Object.fromEntries(
            Object.entries(value)
              .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
              .map(([key, inner]) => [key, sortKeys(inner)]),
          )
        : value;
  if (typeof policy !== "string") return JSON.stringify(sortKeys(policy));
  try {
    return JSON.stringify(sortKeys(JSON.parse(policy)));
  } catch {
    // Not JSON: the service rejects it on create. Compare it as written.
    return policy;
  }
};

/** Whether two policies are the same JSON document. */
export const samePolicy = (a: object | string, b: object | string): boolean =>
  canonicalPolicy(a) === canonicalPolicy(b);

/** Whether two optional ID lists hold the same IDs, in any order. */
export const sameIds = (a: readonly string[] | undefined, b: readonly string[] | undefined) =>
  JSON.stringify([...(a ?? [])].sort()) === JSON.stringify([...(b ?? [])].sort());

/** Observed tags on an agentic WorkSpaces resource (empty when it is gone). */
export const readTags = (resourceId: string) =>
  workspaces.describeTags({ ResourceId: resourceId }).pipe(
    Effect.map((r): Record<string, string> =>
      Object.fromEntries((r.TagList ?? []).map((tag) => [tag.Key, tag.Value ?? ""])),
    ),
    Effect.catchTag("ResourceNotFoundException", () =>
      Effect.succeed({} as Record<string, string>),
    ),
  );

/** Whether the resource carries this stack's ownership tags for `id`. */
export const isOwned = Effect.fn(function* (id: string, resourceId: string) {
  return yield* hasAlchemyTags(id, yield* readTags(resourceId));
});

/** The tags a resource should carry: the user's, then Alchemy's own. */
export const desiredTagsOf = Effect.fn(function* (
  id: string,
  tags: Record<string, string> | undefined,
) {
  return { ...tags, ...(yield* createInternalTags(id)) };
});

/** Converge the resource's tags on `desired`, from the tags it has now. */
export const syncTags = Effect.fn(function* (resourceId: string, desired: Record<string, string>) {
  const { upsert, removed } = diffTags(yield* readTags(resourceId), desired);
  if (upsert.length > 0) {
    yield* workspaces.createTags({ ResourceId: resourceId, Tags: upsert });
  }
  if (removed.length > 0) {
    yield* workspaces.deleteTags({ ResourceId: resourceId, TagKeys: removed });
  }
});

/**
 * Resolve a create that lost to an existing resource of the same name. When
 * the existing resource carries this stack's tags (a concurrent create, or a
 * create whose state write was lost), use it. Otherwise fail.
 */
export const resolveNameConflict = Effect.fn(function* (
  id: string,
  kind: string,
  name: string,
  conflict: workspaces.ConflictException,
) {
  const resourceId = conflict.ResourceId;
  if (resourceId !== undefined && (yield* isOwned(id, resourceId))) {
    return resourceId;
  }
  return yield* new AgenticResourceNameTaken({
    message: `${kind} "${name}" already exists${resourceId ? ` (${resourceId})` : ""} and is not managed by this stack. Choose another name, or delete it first.`,
    resourceId,
  });
});

/**
 * Bounded retry while a delete is refused because another resource still
 * uses the target (a persona configuration that is itself being deleted).
 */
export const retryWhileInUse = <A, E extends { _tag: string }, R>(
  self: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> =>
  Effect.retry(self, {
    while: (e) => e._tag === "ConflictException",
    schedule: Schedule.max([Schedule.fixed("3 seconds"), Schedule.recurs(10)]),
  });
