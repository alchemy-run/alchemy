import { createInternalTags, diffTags, hasTags, tagRecord } from "alchemy/Tags";
import * as Effect from "effect/Effect";

/**
 * Yandex Cloud labels: the strictest services (IAM) take keys matching
 * `[a-z][-_0-9a-z]*` and values `[-_0-9a-z]*`, both at most 63 characters,
 * at most 64 labels per resource. Alchemy ownership tags (`alchemy::stack`,
 * `alchemy::stage`, `alchemy::id`) become `alchemy_stack`, `alchemy_stage`,
 * `alchemy_id`, and values are lowercased with other characters replaced by
 * `-` (an ownership check compares the same mapping, so a lossy value still
 * matches its own resource).
 */
export const ALCHEMY_LABEL_PREFIX = "alchemy_";

export const alchemyLabelKeys = {
  stack: "alchemy_stack",
  stage: "alchemy_stage",
  id: "alchemy_id",
} as const;

const TAG_PREFIX = "alchemy::";

export const toLabelKey = (tagKey: string): string => {
  const key = tagKey.startsWith(TAG_PREFIX)
    ? `${ALCHEMY_LABEL_PREFIX}${tagKey.slice(TAG_PREFIX.length)}`
    : tagKey;
  return key.toLowerCase();
};

export const toTagKey = (labelKey: string): string =>
  labelKey.startsWith(ALCHEMY_LABEL_PREFIX)
    ? `${TAG_PREFIX}${labelKey.slice(ALCHEMY_LABEL_PREFIX.length)}`
    : labelKey;

export const sanitizeLabelValue = (value: string): string =>
  value
    .toLowerCase()
    .replace(/[^-_0-9a-z]/g, "-")
    .slice(0, 63);

export const toLabels = (tags: Record<string, string> | null | undefined): Record<string, string> =>
  Object.fromEntries(
    Object.entries(tags ?? {}).map(([key, value]) => [toLabelKey(key), sanitizeLabelValue(value)]),
  );

export const createInternalLabels = Effect.fn(function* (id: string) {
  return toLabels(yield* createInternalTags(id));
});

/** Desired labels: the user's, plus Alchemy's ownership labels. */
export const desiredLabels = Effect.fn(function* (
  id: string,
  labels: Record<string, string> | undefined,
) {
  return { ...toLabels(labels), ...(yield* createInternalLabels(id)) };
});

/** Observed labels as a plain record (the SDK's maps allow `undefined` values). */
export const labelRecord = (
  labels: Record<string, string | undefined> | null | undefined,
): Record<string, string> => tagRecord(labels);

export const stripInternalLabels = (
  labels: Record<string, string | undefined> | null | undefined,
): Record<string, string> =>
  Object.fromEntries(
    Object.entries(labelRecord(labels)).filter(([key]) => !key.startsWith(ALCHEMY_LABEL_PREFIX)),
  );

/** Whether `labels` carry this resource's ownership labels. */
export const hasAlchemyLabels = Effect.fn(function* (
  id: string,
  labels: Record<string, string | undefined> | null | undefined,
) {
  return hasTags(yield* createInternalLabels(id), labelRecord(labels));
});

/** Whether `labels` carry any Alchemy stack label (for `list` / nuke). */
export const isAlchemyOwned = (labels: Record<string, string | undefined> | null | undefined) =>
  labels?.[alchemyLabelKeys.stack] !== undefined;

/**
 * Diff observed cloud labels against desired labels. Always pass
 * **observed** labels as `oldLabels`, never `olds.labels` or
 * `output.labels`, so adoption converges.
 */
export const diffLabels = diffTags;

/** Whether two label maps are equal. */
export const sameLabels = (a: Record<string, string>, b: Record<string, string>) => {
  const { removed, upsert } = diffTags(a, b);
  return removed.length === 0 && upsert.length === 0;
};
