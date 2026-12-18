import * as external from "@distilled.cloud/aws/backup-external";
import { createInternalTags, diffTags } from "alchemy/Tags";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value) &&
  !Redacted.isRedacted(value);

/**
 * Convert camelCase props to the service's PascalCase wire members, deeply,
 * dropping `undefined` members so the result compares cleanly against an
 * observed wire value.
 */
export const toWire = <T>(value: unknown): T => {
  if (Array.isArray(value)) return value.map((item) => toWire(item)) as T;
  if (isRecord(value)) {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, nested]) => nested !== undefined)
        .map(([key, nested]) => [key.charAt(0).toUpperCase() + key.slice(1), toWire(nested)]),
    ) as T;
  }
  return value as T;
};

/**
 * Canonical form of a wire value for an observed-against-desired comparison:
 * keys sorted, `undefined` members dropped, secrets unwrapped.
 */
const canonical = (value: unknown): unknown => {
  if (Redacted.isRedacted(value)) return Redacted.value(value);
  if (Array.isArray(value)) return value.map(canonical);
  if (isRecord(value)) {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, nested]) => nested !== undefined && nested !== null)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, nested]) => [key, canonical(nested)]),
    );
  }
  return value;
};

/** Whether two wire values are equal, ignoring key order and absent members. */
export const sameWire = (a: unknown, b: unknown): boolean =>
  JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));

const toTagRecord = (
  tags: { [key: string]: string | undefined } | undefined,
): Record<string, string> =>
  Object.fromEntries(
    Object.entries(tags ?? {}).filter((entry): entry is [string, string] => entry[1] !== undefined),
  );

/**
 * Read the observed tags of an appliance, node, resource provider or resource
 * target. A resource that is gone has no tags.
 */
export const readExternalTags = Effect.fn(function* (arn: string) {
  const response = yield* external
    .listTags({ ResourceArn: arn })
    .pipe(Effect.catchTag("ResourceNotFoundException", () => Effect.undefined));
  return toTagRecord(response?.Tags);
});

/**
 * Sync the tags of a Backup External resource: diff the OBSERVED cloud tags
 * against the desired set (user tags plus Alchemy's ownership tags) and apply
 * only the delta.
 */
export const syncExternalTags = Effect.fn(function* (
  arn: string,
  id: string,
  tags: Record<string, string> | undefined,
) {
  const desired = { ...tags, ...(yield* createInternalTags(id)) };
  const observed = yield* readExternalTags(arn);
  const { removed, upsert } = diffTags(observed, desired);
  if (upsert.length > 0) {
    yield* external.tagResource({
      ResourceArn: arn,
      Tags: Object.fromEntries(upsert.map((tag) => [tag.Key, tag.Value])),
    });
  }
  if (removed.length > 0) {
    yield* external.untagResource({ ResourceArn: arn, TagKeys: removed });
  }
});

/** An appliance that AWS still lists but has finished, or begun, deleting. */
export const isApplianceGone = (status: external.ApplianceManagementStatus): boolean =>
  status === "DELETED" || status === "DELETING";

/** Read an appliance by ARN; a missing or deleted appliance is `undefined`. */
export const getLiveAppliance = Effect.fn(function* (applianceArn: string) {
  const found = yield* external
    .getAppliance({ ApplianceArn: applianceArn })
    .pipe(Effect.catchTag("ResourceNotFoundException", () => Effect.undefined));
  return found && !isApplianceGone(found.ApplianceManagementStatus) ? found : undefined;
});

/** Find the first live appliance with the given name. */
export const findApplianceByName = (applianceName: string) =>
  external.listAppliances.items({}).pipe(
    Stream.filter(
      (item) =>
        item.ApplianceName === applianceName && !isApplianceGone(item.ApplianceManagementStatus),
    ),
    Stream.runHead,
    Effect.map(Option.getOrUndefined),
  );

/** Read a resource provider by ARN; a missing or deleting one is `undefined`. */
export const getLiveResourceProvider = Effect.fn(function* (arn: string) {
  const found = yield* external
    .getResourceProvider({ Arn: arn })
    .pipe(Effect.catchTag("ResourceNotFoundException", () => Effect.undefined));
  return found && found.Status !== "DELETING" ? found : undefined;
});

/** Find the first live resource provider of an appliance with the given name. */
export const findResourceProviderByName = (applianceArn: string, name: string) =>
  external.listResourceProviders.items({ ApplianceArn: applianceArn }).pipe(
    Stream.filter((item) => item.Name === name && item.Status !== "DELETING"),
    Stream.runHead,
    Effect.map(Option.getOrUndefined),
  );

class BackupExternalResourceStillExists extends Data.TaggedError(
  "BackupExternalResourceStillExists",
)<{
  readonly arn: string;
}> {}

/**
 * Wait, bounded, until `observe` reports a deleted resource as gone. Deletion
 * is confirmed by the appliance, so it settles shortly after the delete call.
 */
export const waitUntilGone = <A, E extends { _tag: string }, R>(
  arn: string,
  observe: Effect.Effect<A | undefined, E, R>,
) =>
  observe.pipe(
    Effect.flatMap((live) =>
      live === undefined
        ? Effect.void
        : Effect.fail(new BackupExternalResourceStillExists({ arn })),
    ),
    Effect.retry({
      while: (error) => error._tag === "BackupExternalResourceStillExists",
      schedule: Schedule.max([Schedule.spaced("3 seconds"), Schedule.recurs(15)]),
    }),
  );
