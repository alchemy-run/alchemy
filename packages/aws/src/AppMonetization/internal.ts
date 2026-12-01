/**
 * Shared internal helpers for the AppMonetization service.
 * NOT exported from the service barrel.
 */
import * as appmonetization from "@distilled.cloud/aws/appmonetization";
import { Region, type RegionName } from "@distilled.cloud/aws/Region";
import { diffTags } from "alchemy/Tags";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";

/**
 * AWS App Monetization has an endpoint only in US East (Ohio). An app is a
 * regional resource, so this stays the one region Alchemy uses until a
 * resource can name another.
 *
 * @internal
 */
export const APP_MONETIZATION_REGION: RegionName = "us-east-2";

/**
 * Run a distilled App Monetization effect in {@link APP_MONETIZATION_REGION},
 * whatever region the stack or the host runs in.
 *
 * `Region`'s service value is an `Effect<RegionName>`, so it is provided as
 * an effect, not a bare string.
 *
 * @internal
 */
export const inAppMonetizationRegion = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> =>
  effect.pipe(Effect.provideService(Region, Effect.succeed(APP_MONETIZATION_REGION)));

/**
 * The wire TagMap is `{ [key: string]: string | undefined }`. Collapse it to
 * a plain `Record<string, string>` so it can be diffed with `diffTags`.
 */
export const definedTags = (tags?: {
  [key: string]: string | undefined;
}): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(tags ?? {})) {
    if (value !== undefined) {
      out[key] = value;
    }
  }
  return out;
};

/**
 * The tags on an app, plan, metric or one-time price, read from the cloud.
 * A resource that no longer exists has no tags.
 */
export const observeTags = (resourceArn: string) =>
  appmonetization.listTagsForResource({ resourceArn }).pipe(
    Effect.map((response) => definedTags(response.tags)),
    Effect.catchTag("ResourceNotFoundException", () => Effect.succeed({})),
  );

/**
 * Converge a resource's tags to `desired`, diffing against the tags observed
 * in the cloud so an adopted resource with foreign tags converges too.
 */
export const syncTags = Effect.fn(function* (resourceArn: string, desired: Record<string, string>) {
  const observed = yield* observeTags(resourceArn);
  const { upsert, removed } = diffTags(observed, desired);
  if (upsert.length > 0) {
    yield* appmonetization.tagResource({
      resourceArn,
      tags: Object.fromEntries(upsert.map((tag) => [tag.Key, tag.Value])),
    });
  }
  if (removed.length > 0) {
    yield* appmonetization.untagResource({ resourceArn, tagKeys: removed });
  }
});

/**
 * Canonical JSON of a value: object keys sorted and `undefined` members
 * dropped, so two definitions compare equal whatever order the API or the
 * user wrote their members in.
 */
export const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, inner: unknown) =>
    inner !== null && typeof inner === "object" && !Array.isArray(inner)
      ? Object.fromEntries(
          Object.entries(inner)
            .filter(([, member]) => member !== undefined && member !== null)
            .sort(([a], [b]) => a.localeCompare(b)),
        )
      : inner,
  );

/**
 * Whether every member `desired` sets holds the same value in `observed`.
 * Members the API adds on its own (defaults it fills in) are ignored, so a
 * definition the user didn't change never reads as drifted.
 */
export const isSubsetOf = (desired: unknown, observed: unknown): boolean => {
  if (desired === undefined || desired === null) return true;
  if (Array.isArray(desired)) {
    return (
      Array.isArray(observed) &&
      desired.length === observed.length &&
      desired.every((item, index) => isSubsetOf(item, observed[index]))
    );
  }
  if (typeof desired === "object") {
    if (observed === null || typeof observed !== "object") return false;
    const record = observed as Record<string, unknown>;
    return Object.entries(desired).every(([key, value]) => isSubsetOf(value, record[key]));
  }
  return desired === observed;
};

/**
 * Retry a write to an app's draft that lost a race. Plans and metrics of one
 * app share one draft revision, so two written at once (as a deploy does)
 * collide: the loser fails with `RevisionConflictException` and nothing of
 * it is applied, which makes it safe to send again.
 */
export const retryRevisionConflict = <A, E extends { readonly _tag: string }, R>(
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> =>
  effect.pipe(
    Effect.retry({
      while: (error) => error._tag === "RevisionConflictException",
      schedule: Schedule.exponential("200 millis").pipe(Schedule.jittered),
      times: 8,
    }),
  );

/** The ids of every app in the ambient account and region that isn't deleted. */
export const listAppIds = appmonetization.listApps.items({}).pipe(
  Stream.filter((app) => app.status !== "DELETED"),
  Stream.map((app) => app.appId),
  Stream.runCollect,
  Effect.map((chunk) => Array.from(chunk)),
);

/**
 * Publish the app's draft offering. Publishes of one app that overlap fail
 * with a conflict, so those are retried a few times.
 */
export const publishDraft = (appId: string) =>
  appmonetization.publishDraft({ appId }).pipe(
    Effect.retry({
      while: (error) => error._tag === "ConflictException",
      schedule: Schedule.exponential("500 millis"),
      times: 5,
    }),
  );

/**
 * Take an archived plan or metric off sale. Archiving only removes it from
 * the draft: when `isPublished` says the published offering still holds it,
 * the draft is published so the removal takes effect.
 *
 * A draft that can't be published yet is left for the removal that makes it
 * publishable. Deleting a plan leaves the metric it granted unused, which
 * blocks a publish until that metric is archived too, and that metric's own
 * removal then publishes.
 */
export const publishRemoval = Effect.fn(function* <E, R>(
  appId: string,
  isPublished: Effect.Effect<boolean, E, R>,
) {
  if (yield* isPublished) {
    yield* publishDraft(appId).pipe(
      Effect.catchTag(
        ["InvalidConfigurationException", "ResourceNotFoundException"],
        () => Effect.void,
      ),
    );
  }
});
