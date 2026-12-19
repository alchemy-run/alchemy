import { createPhysicalName } from "alchemy/PhysicalName";
import { createInternalTags, diffTags, hasTags, type Tags } from "alchemy/Tags";
import * as Effect from "effect/Effect";

/**
 * Fly App has no labels. Ownership is stamped onto Machine
 * `config.metadata` (and encoded into Volume/Secret names) as
 * `alchemy.stack` / `alchemy.stage` / `alchemy.id`.
 *
 * Names here are Fly-prefixed so `export *` from this module does not
 * collide with Hetzner Labels or `alchemy/src/Ref.ts`.
 */
export const ALCHEMY_METADATA_PREFIX = "alchemy.";

export const alchemyMetadataKeys = {
  stack: "alchemy.stack",
  stage: "alchemy.stage",
  id: "alchemy.id",
  type: "alchemy.type",
  replica: "alchemy.replica",
  instance: "alchemy.instance",
  fqn: "alchemy.fqn",
  baseName: "alchemy.base-name",
  generation: "alchemy.generation",
  workload: "alchemy.workload",
  sequence: "alchemy.sequence",
  count: "alchemy.count",
  image: "alchemy.image",
  containerImageSet: "alchemy.container-image-set",
  phase: "alchemy.phase",
  protocol: "alchemy.deployment-protocol",
  roles: "alchemy.readiness-roles",
  role: "alchemy.readiness-role",
  predecessors: "alchemy.predecessors",
  restored: "alchemy.idle-policy-restored",
  checkedInstance: "alchemy.checked-instance",
  secretsVersion: "alchemy.min-secrets-version",
} as const;

export type FlyAlchemyType = "Fly.Machine" | "Fly.Service";

const TAG_PREFIX = "alchemy::";

export const toMetadataKey = (tagKey: string): string =>
  tagKey.startsWith(TAG_PREFIX)
    ? `${ALCHEMY_METADATA_PREFIX}${tagKey.slice(TAG_PREFIX.length)}`
    : tagKey;

export const toTagKeyFromMetadata = (metadataKey: string): string =>
  metadataKey.startsWith(ALCHEMY_METADATA_PREFIX)
    ? `${TAG_PREFIX}${metadataKey.slice(ALCHEMY_METADATA_PREFIX.length)}`
    : metadataKey;

export const toMachineMetadata = (
  tags: Record<string, string> | null | undefined,
): Record<string, string> =>
  Object.fromEntries(Object.entries(tags ?? {}).map(([key, value]) => [toMetadataKey(key), value]));

export const fromMachineMetadata = (
  metadata: Record<string, string> | null | undefined,
): Record<string, string> =>
  Object.fromEntries(
    Object.entries(metadata ?? {}).map(([key, value]) => [toTagKeyFromMetadata(key), value]),
  );

export const createInternalMetadata = Effect.fn(function* (id: string) {
  return toMachineMetadata(yield* createInternalTags(id));
});

/**
 * Stamp alchemy ownership plus `alchemy.type` onto Machine config.metadata.
 */
export const createMachineMetadata = Effect.fn(function* (id: string, type: FlyAlchemyType) {
  return {
    ...(yield* createInternalMetadata(id)),
    [alchemyMetadataKeys.type]: type,
  };
});

export const stripInternalMetadata = (
  metadata: Record<string, string> | null | undefined,
): Record<string, string> =>
  Object.fromEntries(
    Object.entries(metadata ?? {}).filter(([key]) => !key.startsWith(ALCHEMY_METADATA_PREFIX)),
  );

export const hasAlchemyMetadata = Effect.fn(function* (id: string, metadata: Tags | undefined) {
  const expected = yield* createInternalMetadata(id);
  return hasTags(expected, metadata);
});

/** True when observed Machine metadata was stamped by Alchemy. */
export const isAlchemyOwnedMetadata = (
  metadata: Record<string, string | undefined> | null | undefined,
): boolean => {
  const stack = metadata?.[alchemyMetadataKeys.stack];
  return stack !== undefined && stack.length > 0;
};

/**
 * Diff observed Machine metadata against desired. Always pass **observed**
 * cloud metadata as `oldMetadata` — never `olds.metadata` or
 * `output.metadata` — so adoption converges.
 */
export const diffMachineMetadata = diffTags;

/**
 * An App name is a DNS label (`{name}.fly.dev`, `{name}.flycast`), so Fly
 * accepts up to 63 chars.
 */
export const FLY_APP_NAME_MAX_LENGTH = 63;

/** Every other Fly name (Machine, Secret, Postgres, Redis, …) allows 30 chars. */
const FLY_RESOURCE_NAME_MAX_LENGTH = 30;

const createFlyName = Effect.fn(function* (id: string, maxLength: number) {
  const raw = yield* createPhysicalName({ id, lowercase: true, maxLength });
  return /^[a-z]/.test(raw) ? raw : `f${raw}`.slice(0, maxLength);
});

/**
 * Fly App names: `createPhysicalName({ lowercase: true, maxLength: 63 })`,
 * then force a leading letter (`f` prefix if needed). Globally unique.
 */
export const createFlyAppName = (id: string) => createFlyName(id, FLY_APP_NAME_MAX_LENGTH);

/**
 * Machine / Secret / SecretKey / Sprite / Postgres / Redis / Bucket
 * physical names use the same shape as App names, clipped to 30 chars, so
 * `list()` can recognize alchemy-owned rows without labels.
 *
 * Fly Volume names reject hyphens (`[a-z0-9_]`, max 30). Use
 * {@link createFlyVolumeName} for Volumes.
 */
export const createFlyResourceName = (id: string) =>
  createFlyName(id, FLY_RESOURCE_NAME_MAX_LENGTH);

/**
 * Fly Volume names: same physical-name shape as App, but underscore
 * delimited. Fly rejects hyphens (`[a-z0-9_]`, max 30).
 */
export const createFlyVolumeName = Effect.fn(function* (id: string) {
  const raw = yield* createPhysicalName({
    id,
    lowercase: true,
    maxLength: 30,
    delimiter: "_",
  });
  // createPhysicalName keeps hyphens in the stack/stage prefix; Fly
  // Volume names only allow [a-z0-9_].
  return sanitizeFlyVolumeName(raw);
});

/**
 * Sanitize a user-supplied Fly App / Volume / Secret name: lowercase,
 * DNS-compatible (`[a-z0-9-]`), force a leading letter, max `maxLength` chars (30 by default).
 */
export const sanitizeFlyAppName = (name: string, maxLength = 30): string => {
  const lowered = name
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");
  const clipped =
    lowered.length > maxLength ? lowered.slice(0, maxLength).replace(/-+$/g, "") : lowered;
  const raw = clipped.length === 0 ? "f" : clipped;
  return /^[a-z]/.test(raw) ? raw : `f${raw}`.slice(0, maxLength);
};

/**
 * Sanitize a user-supplied Fly Volume name: lowercase alphanumeric and
 * underscores only, force a leading letter, max 30 chars.
 */
export const sanitizeFlyVolumeName = (name: string): string => {
  const lowered = name
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "");
  const clipped = lowered.length > 30 ? lowered.slice(0, 30).replace(/_+$/g, "") : lowered;
  const raw = clipped.length === 0 ? "f" : clipped;
  return /^[a-z]/.test(raw) ? raw : `f${raw}`.slice(0, 30);
};

/**
 * True when `name` matches the `createPhysicalName` + leading-letter shape
 * used for alchemy-owned Fly Apps / Volumes / Secrets / SecretKeys.
 *
 * Untruncated names have at least four segments (`{stack}-{id}-{stage}-{suffix}`
 * or `_`-delimited for Volumes/Secrets) with a 16-char RFC4648 base32 instance
 * suffix (15 chars only when a leading digit or delimiter forced an `f` prefix
 * at the max length boundary). Truncated names keep an unbroken 24-char base32
 * hash+suffix tail (23 chars if `f`-clipped at max length) with at most one
 * delimiter kind.
 */
export const matchesAlchemyPhysicalName = (name: string | undefined): boolean => {
  if (name === undefined || name.length === 0 || name.length > FLY_APP_NAME_MAX_LENGTH) {
    return false;
  }
  if (!/^[a-z][a-z0-9_-]*$/.test(name)) return false;

  const hasHyphen = name.includes("-");
  const hasUnderscore = name.includes("_");
  if (hasHyphen && hasUnderscore) return false;
  if (hasUnderscore && name.length > FLY_RESOURCE_NAME_MAX_LENGTH) return false;

  const fPrefixed = /^f[0-9_-]/.test(name);
  const atMaxLength =
    name.length === FLY_RESOURCE_NAME_MAX_LENGTH ||
    (!hasUnderscore && name.length === FLY_APP_NAME_MAX_LENGTH);

  if (hasHyphen || hasUnderscore) {
    const delimiter = hasHyphen ? "-" : "_";
    const parts = name.split(delimiter);
    const last = parts.at(-1) ?? "";
    if (
      parts.length >= 4 &&
      parts[0]!.length > 0 &&
      /^[a-z2-7]+$/.test(last) &&
      (last.length === 16 || (last.length === 15 && atMaxLength && fPrefixed))
    ) {
      return true;
    }
  }

  // Truncated names append an unbroken 8-char hash + 16-char instance suffix
  // (24 base32 chars; 23 if prepending `f` clipped the last character).
  const hasTruncatedTail =
    /[a-z2-7]{24}$/.test(name) || (atMaxLength && fPrefixed && /[a-z2-7]{23}$/.test(name));
  if (!hasTruncatedTail) return false;

  if (hasHyphen) {
    return atMaxLength;
  }
  // Underscore-delimited (`createFlyVolumeName`) and delimiter-less truncated
  // names can be 24..30 chars (when `sanitizeFlyVolumeName` collapses or strips
  // underscores in the 6-char prefix) or 63 chars (for a delimiter-less App name).
  return (
    (name.length >= 24 && name.length <= FLY_RESOURCE_NAME_MAX_LENGTH) ||
    (!hasUnderscore && name.length === FLY_APP_NAME_MAX_LENGTH)
  );
};
