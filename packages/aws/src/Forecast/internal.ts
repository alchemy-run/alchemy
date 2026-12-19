import * as forecast from "@distilled.cloud/aws/forecast";
import { diffTags } from "alchemy/Tags";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { type RedactedTags, revealTagValues } from "../internal/RedactedTags.ts";

/**
 * Coerce a Forecast wire tag list (`{ Key, Value }[]`, both `Redacted` because
 * the model marks tags sensitive) into a plain `Record<string, string>`.
 */
export const toTagRecord = (tags: forecast.Tag[] | undefined): Record<string, string> =>
  Object.fromEntries(
    (tags ?? []).map((t) => [Redacted.value(t.Key), Redacted.value(t.Value)] as const),
  );

/** A desired tag record as the Forecast wire tag list. */
export const toWireTags = (tags: RedactedTags): forecast.Tag[] =>
  Object.entries(tags).map(([Key, Value]) => ({ Key: Redacted.make(Key), Value }));

/**
 * Read the observed tags of a Forecast resource by ARN. Tag reads are
 * best-effort — a failure (e.g. a race with deletion) reports no tags.
 */
export const readForecastTags = Effect.fn(function* (arn: string) {
  const response = yield* forecast
    .listTagsForResource({ ResourceArn: arn })
    .pipe(Effect.orElseSucceed(() => undefined));
  return toTagRecord(response?.Tags);
});

/**
 * Sync tags on a Forecast resource: diff the OBSERVED cloud tags against the
 * desired set and apply only the delta.
 */
export const syncForecastTags = Effect.fn(function* (arn: string, desiredTags: RedactedTags) {
  const observedTags = yield* readForecastTags(arn);
  const { removed, upsert } = diffTags(observedTags, revealTagValues(desiredTags));
  if (upsert.length > 0) {
    yield* forecast.tagResource({
      ResourceArn: arn,
      Tags: upsert.map((t) => ({ Key: Redacted.make(t.Key), Value: Redacted.make(t.Value) })),
    });
  }
  if (removed.length > 0) {
    yield* forecast.untagResource({
      ResourceArn: arn,
      TagKeys: removed.map((key) => Redacted.make(key)),
    });
  }
});

/**
 * Coerce a generated physical name into Forecast's identifier constraint
 * (`^[a-zA-Z][a-zA-Z0-9_]*` — underscores only, must start with a letter).
 * `createPhysicalName` emits DNS-style hyphens, which Forecast rejects.
 */
export const toForecastName = (name: string) => {
  const sanitized = name.replaceAll(/[^a-zA-Z0-9_]/g, "_");
  return /^[a-zA-Z]/.test(sanitized) ? sanitized : `f${sanitized.slice(0, 62)}`;
};
