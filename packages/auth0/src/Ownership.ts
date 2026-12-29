import { createInternalTags, diffTags } from "alchemy/Tags";
import * as Effect from "effect/Effect";

/** The three metadata keys that mark an object as Alchemy's. */
export interface MetadataMarkerKeys {
  readonly stack: string;
  readonly stage: string;
  readonly id: string;
}

/**
 * The metadata keys Alchemy writes on the Auth0 objects that carry a
 * metadata map (`Client.client_metadata`, `Connection.metadata`). Auth0
 * accepts `:` in their keys, so they are the same `alchemy::*` keys every
 * other provider uses.
 *
 * A Client or Connection holds at most 10 metadata keys, so 7 are left for
 * user metadata.
 */
export const alchemyMetadataKeys = {
  stack: "alchemy::stack",
  stage: "alchemy::stage",
  id: "alchemy::id",
} as const satisfies MetadataMarkerKeys;

/**
 * The metadata keys Alchemy writes on an Organization. Organization metadata
 * keys must match `^[a-zA-Z0-9]\w*$` (`POST /organizations` answers 400
 * "Metadata keys not matching regex '/^[a-zA-Z0-9]\w*$/' are not allowed",
 * observed 2026-12-11), so they use `_` instead of `::`. An Organization
 * holds at most 25 metadata keys, so 22 are left for user metadata.
 */
export const organizationMetadataKeys = {
  stack: "alchemy_stack",
  stage: "alchemy_stage",
  id: "alchemy_id",
} as const satisfies MetadataMarkerKeys;

/**
 * The metadata keys Alchemy writes on a custom domain. `domain_metadata`
 * keys must match `^[a-zA-Z0-9]\w*$` like an Organization's
 * (`POST /custom-domains` answers 400 "Domain metadata keys not matching
 * regex '/^[a-zA-Z0-9]\w*$/' are not allowed", observed 2026-12-11). A
 * custom domain holds at most 10 metadata keys, so 7 are left for user
 * metadata.
 */
export const customDomainMetadataKeys = organizationMetadataKeys;

const MARKER_PREFIX = "alchemy::";

/** This resource's markers under the given keys. */
const markersOf = Effect.fn(function* (id: string, keys: MetadataMarkerKeys) {
  const tags = yield* createInternalTags(id);
  return {
    [keys.stack]: tags["alchemy::stack"],
    [keys.stage]: tags["alchemy::stage"],
    [keys.id]: tags["alchemy::id"],
  } as Record<string, string>;
});

/** Auth0 caps metadata values at 255 characters. */
const MAX_METADATA_VALUE = 255;

/** A metadata map as Auth0 returns it (values are strings, or absent). */
export type ObservedMetadata = { readonly [key: string]: unknown } | null | undefined;

const stringEntries = (metadata: ObservedMetadata): Record<string, string> =>
  Object.fromEntries(
    Object.entries(metadata ?? {}).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    ),
  );

/** The user's metadata, without Alchemy's markers. */
export const userMetadata = (
  metadata: ObservedMetadata,
  keys: MetadataMarkerKeys = alchemyMetadataKeys,
): Record<string, string> => {
  const markerKeys = new Set(Object.values(keys));
  return Object.fromEntries(
    Object.entries(stringEntries(metadata)).filter(
      ([key]) => !key.startsWith(MARKER_PREFIX) && !markerKeys.has(key),
    ),
  );
};

/** The metadata Alchemy wants on the object: the user's keys plus the markers. */
export const desiredMetadata = Effect.fn(function* (
  id: string,
  user: Record<string, string> | undefined,
  keys: MetadataMarkerKeys = alchemyMetadataKeys,
) {
  const markers = yield* markersOf(id, keys);
  return {
    // Sent as they are: Auth0 refuses a value that is too long, where cutting
    // it here would silently store another one.
    ...user,
    ...Object.fromEntries(
      Object.entries(markers).map(([key, value]) => [key, value.slice(0, MAX_METADATA_VALUE)]),
    ),
  } as Record<string, string>;
});

/**
 * The PATCH body that turns the observed metadata into the desired one, or
 * `undefined` when they already match. Auth0 merges a metadata PATCH into
 * the stored map and removes a key sent as `null` (observed on
 * `PATCH /clients/{id}` 2026-12-11), so the body holds only the keys that
 * change.
 */
export const metadataPatch = (
  observed: ObservedMetadata,
  desired: Record<string, string>,
): Record<string, string | null> | undefined => {
  const { upsert, removed } = diffTags(stringEntries(observed), desired);
  if (upsert.length === 0 && removed.length === 0) return undefined;
  return {
    ...Object.fromEntries(upsert.map((tag) => [tag.Key, tag.Value])),
    ...Object.fromEntries(removed.map((key) => [key, null])),
  };
};

/** Whether the object carries this resource's markers (stack, stage and logical id). */
export const hasOwnMarkers = Effect.fn(function* (
  id: string,
  metadata: ObservedMetadata,
  keys: MetadataMarkerKeys = alchemyMetadataKeys,
) {
  const markers = yield* markersOf(id, keys);
  const observed = stringEntries(metadata);
  return Object.entries(markers).every(
    ([key, value]) => observed[key] === value.slice(0, MAX_METADATA_VALUE),
  );
});

/**
 * Whether the object carries all three Alchemy markers, from any stack. `list`
 * keeps only these, so nuke never sees an object Alchemy did not create.
 */
export const isAlchemyManaged = (
  metadata: ObservedMetadata,
  keys: MetadataMarkerKeys = alchemyMetadataKeys,
): boolean => {
  const observed = stringEntries(metadata);
  return Object.values(keys).every((key) => typeof observed[key] === "string");
};

/**
 * Objects with no metadata map (ResourceServer, Role) are owned through their
 * name: the physical name `createPhysicalName` builds is
 * `${stack}-${id}-${stage}-` followed by 16 base32 characters of the
 * resource's instance id.
 */
const PHYSICAL_NAME_SUFFIX = /-[a-z2-7]{16}$/;

/**
 * A physical name longer than 64 characters is truncated to exactly 64: the
 * prefix is cut and the name ends with 8 base32 characters of a hash of the
 * full name followed by the 16 of the instance id, with no `-` between them.
 */
const TRUNCATED_PHYSICAL_NAME_LENGTH = 64;
const TRUNCATED_PHYSICAL_NAME_SUFFIX = /[a-z2-7]{24}$/;

/**
 * Whether a name has the shape of an Alchemy physical name, from any stack.
 * `list` keeps only these for objects owned by name. `maxLength` is the
 * length the names were generated with (Actions allow 63 characters).
 */
export const hasPhysicalNameShape = (
  name: string | undefined,
  maxLength: number = TRUNCATED_PHYSICAL_NAME_LENGTH,
): boolean =>
  name !== undefined &&
  (PHYSICAL_NAME_SUFFIX.test(name) ||
    (name.length === maxLength && TRUNCATED_PHYSICAL_NAME_SUFFIX.test(name)));
