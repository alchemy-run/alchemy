import { createInternalTags, diffTags, hasTags } from "alchemy/Tags";
import * as Effect from "effect/Effect";

/**
 * Polar metadata keys are capped at 40 characters and values at 500. The
 * Alchemy ownership tags (`alchemy::stack`, `alchemy::stage`, `alchemy::id`)
 * are stored as `alchemy_stack`, `alchemy_stage`, and `alchemy_id`.
 */
export const ALCHEMY_METADATA_PREFIX = "alchemy_";

/** The metadata keys Alchemy uses to mark the Polar objects it owns. */
export const alchemyMetadataKeys = {
  stack: "alchemy_stack",
  stage: "alchemy_stage",
  id: "alchemy_id",
  /**
   * The resource's instance id, which changes when it is replaced. It tells
   * the replacement apart from the old generation, which has the same
   * logical id until the engine deletes it.
   */
  instance: "alchemy_instance",
} as const;

const TAG_PREFIX = "alchemy::";

/** A Polar metadata value as the API returns it. */
export type PolarMetadataValue = string | number | boolean;

/** Polar metadata as the API returns it. */
export type PolarMetadata = { readonly [key: string]: PolarMetadataValue | undefined };

const toMetadataKey = (tagKey: string): string =>
  tagKey.startsWith(TAG_PREFIX)
    ? `${ALCHEMY_METADATA_PREFIX}${tagKey.slice(TAG_PREFIX.length)}`
    : tagKey;

/** Normalize Polar metadata to strings, the shape Alchemy diffs and returns. */
export const metadataStrings = (
  metadata: PolarMetadata | null | undefined,
): Record<string, string> =>
  Object.fromEntries(
    Object.entries(metadata ?? {}).flatMap(([key, value]) =>
      value === undefined ? [] : [[key, String(value)]],
    ),
  );

/** User metadata with the Alchemy ownership keys removed. */
export const userMetadata = (metadata: PolarMetadata | null | undefined): Record<string, string> =>
  Object.fromEntries(
    Object.entries(metadataStrings(metadata)).filter(
      ([key]) => !key.startsWith(ALCHEMY_METADATA_PREFIX),
    ),
  );

/** The ownership metadata for the resource with logical id `id`. */
export const createInternalMetadata = Effect.fn(function* (id: string) {
  const tags = yield* createInternalTags(id);
  return Object.fromEntries(
    Object.entries(tags).map(([key, value]) => [toMetadataKey(key), value.slice(0, 500)]),
  );
});

/** The full metadata to write: the user's keys, then the ownership keys. */
export const desiredMetadata = Effect.fn(function* (
  id: string,
  instanceId: string,
  metadata: Record<string, string> | undefined,
) {
  return {
    ...metadata,
    ...(yield* createInternalMetadata(id)),
    [alchemyMetadataKeys.instance]: instanceId,
  };
});

/** Whether `metadata` carries this stack's ownership keys for `id`. */
export const hasAlchemyMetadata = Effect.fn(function* (
  id: string,
  metadata: PolarMetadata | null | undefined,
) {
  return hasTags(yield* createInternalMetadata(id), metadataStrings(metadata));
});

/** Whether `metadata` was written by any Alchemy stack. */
export const isAlchemyOwned = (metadata: PolarMetadata | null | undefined) =>
  metadata?.[alchemyMetadataKeys.stack] !== undefined;

/**
 * Whether the observed metadata differs from the desired metadata. Polar
 * replaces the whole metadata map on update, so a change sends it whole.
 */
export const metadataChanged = (
  observed: PolarMetadata | null | undefined,
  desired: Record<string, string>,
) => {
  const { upsert, removed } = diffTags(metadataStrings(observed), desired);
  return upsert.length > 0 || removed.length > 0;
};
