import * as volumes from "@distilled.cloud/daytona/v2/volumes";
import { unownedUnlessPrevious } from "alchemy/AdoptPolicy";
import { deepEqual, isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import { declarable } from "./internal/Declared.ts";
import { isOwnedName, resolveName } from "./internal/Names.ts";
import type { Ref } from "./internal/Ref.ts";
import {
  deleteVolumeById,
  ensureVolume,
  getVolume,
  isLive,
  toBucketRequest,
  toVolumeAttributes,
  waitForVolume,
} from "./internal/Volumes.ts";
import type { Providers } from "./Providers.ts";

/** A secret, by name. Accepts a `DaytonaV2.Secret` or `{ name }`. */
export type VolumeSecretRef = { readonly name: string };

/** Credentials for an external S3-compatible bucket volume. */
export interface VolumeBucketCredentials {
  /** Project secret name holding the S3 access key ID. */
  accessKeySecret?: Ref<VolumeSecretRef> | string | Redacted.Redacted<string>;
  /** Project secret name holding the S3 secret access key. */
  secretKeySecret?: Ref<VolumeSecretRef> | string | Redacted.Redacted<string>;
  /** IAM role ARN Daytona assumes (with your organization ID as ExternalId). */
  roleArn?: string;
}

/** Configuration for an external S3-compatible bucket volume. */
export interface VolumeBucketOptions {
  /** Bucket name. */
  name: string;
  /** Bucket origin. @default "external" */
  origin?: "external" | (string & {});
  /** Non-AWS S3 endpoint (`http(s)://...`). Omit for AWS S3. */
  endpoint?: string;
  /** S3 bucket region. */
  region?: string;
  /** Key prefix the volume is scoped to. */
  prefix?: string;
  /** Whether to use path-style bucket addressing. @default false */
  pathStyle?: boolean;
  /** Credentials to access the external bucket. */
  credentials?: VolumeBucketCredentials;
}

export interface VolumeProps {
  /**
   * Project-unique volume name. If omitted, a unique name is generated from
   * the stack, stage, and logical ID. Changing it replaces the volume.
   */
  name?: string;
  /**
   * Volume storage backend: `"disk"` (persistent scratch disk) or `"bucket"`
   * (managed or external S3 object storage). Changing it replaces the volume.
   * @default "disk"
   */
  type?: volumes.VolumeType;
  /**
   * Scratch capacity in GiB for `"disk"` volumes (default 100). Changing it
   * replaces the volume. Not allowed on `"bucket"` volumes.
   */
  sizeGib?: number;
  /**
   * External S3 bucket settings for `"bucket"` volumes. Omit to provision a
   * Daytona-managed bucket. Changing it replaces the volume.
   */
  bucket?: VolumeBucketOptions;
}

export interface VolumeAttributes {
  /** Volume ID (`vol_...`). */
  volumeId: string;
  /** Volume name. */
  name: string;
  /** Volume type (`disk` or `bucket`). */
  type: volumes.VolumeType;
  /** Current status (`ready`, `deleting`, `deleted`, `error`). */
  status: volumes.VolumeStatus;
  /** Scratch capacity in GiB for disk volumes, or `undefined` for bucket volumes. */
  sizeGib: number | undefined;
  /** When the volume was created. */
  createdAt: string;
  /** When the volume metadata last changed. */
  updatedAt: string;
}

export type Volume = Resource<
  "DaytonaV2.Volume",
  VolumeProps,
  VolumeAttributes,
  never,
  Providers,
  VolumeLookup
>;

/** Props for {@link Volume.lookup}: find a volume by ID or name. */
export interface VolumeLookup {
  /** Volume ID (`vol_...`) or name. */
  id: string;
}

/**
 * A Daytona v2 volume: persistent storage mounted into sandboxes at a path.
 * Supports `"disk"` volumes (persistent scratch disks with configurable
 * `sizeGib`) and `"bucket"` volumes (Daytona-managed or external S3 buckets).
 *
 * Volumes are immutable in Daytona v2: changing `name`, `type`, `sizeGib`,
 * or `bucket` replaces the volume.
 *
 * ### Creating a Disk Volume
 * **Example:** A 20 GiB shared build cache
 * ```typescript
 * export const Cache = DaytonaV2.Volume("Cache", {
 *   type: "disk",
 *   sizeGib: 20,
 * });
 * ```
 *
 * ### Creating a Bucket Volume
 * **Example:** Mount an external S3 bucket via IAM role
 * ```typescript
 * export const Datasets = DaytonaV2.Volume("Datasets", {
 *   type: "bucket",
 *   bucket: {
 *     name: "acme-ml-datasets",
 *     region: "us-east-1",
 *     credentials: { roleArn: "arn:aws:iam::123456789012:role/daytona-s3" },
 *   },
 * });
 * ```
 *
 * ### Looking up an Existing Volume
 * **Example:** Reference a volume managed outside this stack
 * ```typescript
 * const shared = DaytonaV2.Volume.lookup({ id: "datasets" });
 * ```
 *
 * @resource
 * @product Volume
 */
export const Volume = declarable<Volume>()(Resource<Volume>("DaytonaV2.Volume"));

/** Like {@link getVolume}, but never falls back to a volume *named* after the id. */
const getVolumeById = (id: string) =>
  volumes.getVolume({ id, id_only: true }).pipe(
    Effect.map((v) => (isLive(v) ? v : undefined)),
    Effect.catchTag("NotFound", () => Effect.undefined),
  );

/** A protected volume is in `error`; recovering it would delete it. */
export class ProtectedVolumeErrored extends Data.TaggedError("DaytonaV2.ProtectedVolumeErrored")<{
  readonly volumeId: string;
}> {
  override get message() {
    return `Daytona v2 volume ${this.volumeId} is in error and protected from deletion; delete it yourself or lift the protection`;
  }
}

const comparableBucket = (bucket: VolumeBucketOptions | undefined) => {
  const req = toBucketRequest(bucket);
  if (req === undefined) return undefined;
  const unwrap = (v: string | Redacted.Redacted<string> | null | undefined) =>
    v == null ? undefined : Redacted.isRedacted(v) ? Redacted.value(v) : v;
  return {
    ...req,
    credentials: req.credentials
      ? {
          access_key_secret: unwrap(req.credentials.access_key_secret),
          secret_key_secret: unwrap(req.credentials.secret_key_secret),
          role_arn: req.credentials.role_arn ?? undefined,
        }
      : undefined,
  };
};

export const VolumeProvider = () =>
  Provider.effect(
    Volume,
    Effect.succeed({
      stables: ["volumeId", "createdAt"],
      list: Effect.fn(function* () {
        const all = yield* volumes.listVolumes.items({}).pipe(Stream.runCollect);
        return Array.from(all).filter(isLive).map(toVolumeAttributes);
      }),
      diff: Effect.fn(function* ({ id, olds, news, output }) {
        if (output === undefined) return undefined;
        const props = news as VolumeProps;
        const name = isResolved(props.name)
          ? yield* resolveName(id, props.name, props.name === undefined ? output.name : undefined)
          : output.name;
        const typeChanged = isResolved(props.type) && (props.type ?? "disk") !== output.type;
        const sizeChanged =
          isResolved(props.sizeGib) &&
          props.sizeGib !== undefined &&
          props.sizeGib !== output.sizeGib;
        const bucketChanged =
          olds !== undefined &&
          isResolved(props.bucket) &&
          !deepEqual(comparableBucket(props.bucket), comparableBucket(olds.bucket));
        // A volume in `error`, or gone, never comes back. Plan it as a replacement
        // so mounts pick up the new volume id instead of the dead one.
        const live = yield* getVolumeById(output.volumeId);
        const errored = live === undefined || live.status === "error";
        if (name !== output.name || typeChanged || sizeChanged || bucketChanged || errored) {
          // A generated name gets a fresh physical name per generation, so the
          // replacement can be created first and the old one deleted after its
          // dependents move (Daytona refuses to delete a volume a sandbox mounts).
          // Only a user-chosen name that stays the same must delete first.
          return {
            action: "replace",
            deleteFirst: errored || (props.name !== undefined && name === output.name),
          } as const;
        }
      }),
      lookup: Effect.fn(function* ({ id }) {
        const found = yield* getVolume(id);
        return found === undefined ? undefined : toVolumeAttributes(found);
      }),
      read: Effect.fn(function* ({ id, olds, output, previous }) {
        const name = yield* resolveName(id, olds?.name, output?.name);
        const byId = output ? yield* getVolumeById(output.volumeId) : undefined;
        const found = byId ?? (yield* getVolume(name));
        if (found === undefined) return undefined;
        const attrs = toVolumeAttributes(found);
        const isSameId = output !== undefined && found.id === output.volumeId;
        return (yield* isOwnedName(id, found.name, isSameId))
          ? attrs
          : unownedUnlessPrevious(attrs, previous, "volumeId");
      }),
      reconcile: Effect.fn(function* ({ id, news, output, protected: isProtected }) {
        const name = yield* resolveName(id, news.name, output?.name);
        let byId = output ? yield* getVolumeById(output.volumeId) : undefined;
        // A volume of ours in `error` never recovers: delete it and recreate.
        if (byId?.status === "error") {
          if (isProtected) return yield* new ProtectedVolumeErrored({ volumeId: byId.id });
          yield* deleteVolumeById(byId.id);
          byId = undefined;
        }
        const ownedByName = yield* isOwnedName(id, name, false);
        if (byId === undefined && ownedByName) {
          const byName = yield* getVolume(name);
          if (byName?.status === "error") {
            if (isProtected) return yield* new ProtectedVolumeErrored({ volumeId: byName.id });
            yield* deleteVolumeById(byName.id);
          }
        }
        const volume =
          byId && byId.name === name
            ? byId.status === "ready"
              ? byId
              : yield* waitForVolume(byId.id)
            : yield* ensureVolume({
                name,
                type: news.type,
                sizeGib: news.sizeGib,
                bucket: toBucketRequest(news.bucket),
                // Only adopt on 409 Conflict if the name is an alchemy-generated physical name.
                adoptOnConflict: ownedByName,
              });
        return toVolumeAttributes(volume);
      }),
      delete: Effect.fn(function* ({ output }) {
        yield* deleteVolumeById(output.volumeId);
      }),
    }),
  );
