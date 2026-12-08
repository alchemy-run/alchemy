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
import { parentPending } from "./internal/Pending.ts";
import type { Ref } from "./internal/Ref.ts";
import { rejectV0State } from "./internal/V0State.ts";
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

/** A secret, by name. Accepts a `Daytona.Secret` or `{ name }`. */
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
   * Disk volumes need the organization's `disk_volumes` feature; without it
   * the deploy fails with `FeatureNotEnabled`.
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
  "Daytona.Volume",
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
 * A Daytona volume (`vol_...`): storage mounted into sandboxes at a path.
 * A `"disk"` volume is a persistent scratch disk sized by `sizeGib`; a
 * `"bucket"` volume is object storage, either a Daytona-managed bucket or
 * your own S3-compatible one.
 *
 * Each sandbox works on its own copy of a volume, and writes reach the
 * volume in the background. Other sandboxes see changes only after they pull
 * (`sandbox.volumes.pullVolume(...)`), so don't keep a live SQLite database,
 * or anything else that relies on file locks, on a volume.
 *
 * :::caution
 * Volumes are immutable in Daytona: changing `name`, `type`, `sizeGib`
 * or `bucket` replaces the volume, and a replaced disk volume's data is gone.
 * A sandbox's mounts are fixed when it is created, so sandboxes that mount
 * the volume are replaced too. A volume in `error` never recovers, so the
 * next deploy replaces it.
 * :::
 *
 * ### Creating a Disk Volume
 * **Example:** A 20 GiB shared build cache
 * ```typescript
 * export const Cache = Daytona.Volume("Cache", {
 *   type: "disk",
 *   sizeGib: 20,
 * });
 * ```
 *
 * **Example:** The default 100 GiB disk, with a fixed name
 * ```typescript
 * export const Home = Daytona.Volume("Home", { name: "team-home" });
 * ```
 *
 * ### Creating a Bucket Volume
 * **Example:** A Daytona-managed bucket
 * ```typescript
 * export const Artifacts = Daytona.Volume("Artifacts", { type: "bucket" });
 * ```
 *
 * **Example:** Mount an external S3 bucket via IAM role
 * ```typescript
 * // Daytona assumes the role with your organization ID as ExternalId.
 * export const Datasets = Daytona.Volume("Datasets", {
 *   type: "bucket",
 *   bucket: {
 *     name: "acme-ml-datasets",
 *     region: "us-east-1",
 *     credentials: { roleArn: "arn:aws:iam::123456789012:role/daytona-s3" },
 *   },
 * });
 * ```
 *
 * **Example:** An S3-compatible bucket with access keys held in project secrets
 * ```typescript
 * export const R2Key = Daytona.Secret("R2Key", {
 *   name: "R2_ACCESS_KEY_ID",
 *   value: Config.Redacted("R2_ACCESS_KEY_ID"),
 *   allowedDomains: ["*.r2.cloudflarestorage.com"],
 * });
 * export const R2Secret = Daytona.Secret("R2Secret", {
 *   name: "R2_SECRET_ACCESS_KEY",
 *   value: Config.Redacted("R2_SECRET_ACCESS_KEY"),
 *   allowedDomains: ["*.r2.cloudflarestorage.com"],
 * });
 *
 * export const Media = Daytona.Volume("Media", {
 *   type: "bucket",
 *   bucket: {
 *     name: "media",
 *     endpoint: "https://<account-id>.r2.cloudflarestorage.com",
 *     prefix: "uploads/",
 *     pathStyle: true,
 *     credentials: { accessKeySecret: R2Key, secretKeySecret: R2Secret },
 *   },
 * });
 * ```
 *
 * ### Mounting into a Sandbox
 * A volume mounts at most once per sandbox; use `subpath` to mount parts of
 * it. `readOnly` works on bucket volumes only. A sandbox with a volume
 * mounted can't be paused or snapshotted. Mounting a bucket volume needs CA
 * certificates in the sandbox's image (`ca-certificates`): a slim image
 * without them, such as `node:22-bookworm-slim`, fails to start.
 *
 * **Example:** A declared sandbox with a cache and a read-only dataset
 * ```typescript
 * import { Base } from "./images.ts";
 * import { Cache, Datasets } from "./volumes.ts";
 *
 * export const Builder = Daytona.Sandbox("Builder", {
 *   image: Base,
 *   mounts: [
 *     { volume: Cache, path: "/cache", subpath: "pnpm" },
 *     { volume: Datasets, path: "/datasets", readOnly: true },
 *   ],
 * });
 * ```
 *
 * ### Binding to a Runtime
 * `MountVolume` resolves the volume at deploy and needs no key. Pass the
 * mount to sandboxes the host creates.
 *
 * **Example:** A Worker that mounts the cache into every sandbox it creates
 * ```typescript
 * import { Base } from "./images.ts";
 * import { Cache } from "./volumes.ts";
 *
 * export default class Api extends Cloudflare.Worker<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     // init
 *     const sandboxes = yield* Daytona.CreateSandbox(Base);
 *     const cache = yield* Daytona.MountVolume(Cache, { path: "/cache" });
 *     return {
 *       fetch: Effect.gen(function* () {
 *         // runtime
 *         const box = yield* sandboxes.create({ mounts: [cache] });
 *         return yield* HttpServerResponse.json({ sandboxId: box.sandboxId });
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(
 *     Effect.provide(Layer.mergeAll(Daytona.CreateSandboxHttp, Daytona.MountVolumeLive)),
 *   ),
 * ) {}
 * ```
 *
 * ### Runtime Operations
 * **Example:** Pull the latest writes into a running sandbox
 * ```typescript
 * // init
 * const volumes = yield* Daytona.CreateVolume({ prefix: "user-" });
 * const sandboxes = yield* Daytona.CreateSandbox();
 * // runtime
 * const runId = "run-42";
 * const home = yield* volumes.getOrCreate({ name: "user-alice", sizeGib: 20 });
 * const box = yield* sandboxes.create({ mounts: [{ volume: home, path: "/home/daytona/work" }] });
 * yield* box.volumes.pullVolume({ volumeId: home.volumeId, requestId: `pull-${runId}` });
 * ```
 *
 * ### Keeping the Data
 * Destroying the stack deletes the volume and its data; deleting fails while
 * a sandbox still mounts it.
 *
 * **Example:** Keep the volume when the stack goes away
 * ```typescript
 * import * as RemovalPolicy from "alchemy/RemovalPolicy";
 *
 * const home = yield* Daytona.Volume("Home", { sizeGib: 50 }).pipe(RemovalPolicy.retain());
 * ```
 *
 * **Example:** Refuse any deploy that would replace or delete it
 * ```typescript
 * import * as RemovalPolicy from "alchemy/RemovalPolicy";
 *
 * const home = yield* Daytona.Volume("Home", { sizeGib: 50 }).pipe(RemovalPolicy.protect());
 * ```
 *
 * ### Looking up an Existing Volume
 * **Example:** Reference a volume managed outside this stack
 * ```typescript
 * const shared = Daytona.Volume.lookup({ id: "datasets" });
 * ```
 *
 * @resource
 * @product Volume
 */
export const Volume = declarable<Volume>()(Resource<Volume>("Daytona.Volume"));

/** Like {@link getVolume}, but never falls back to a volume *named* after the id. */
const getVolumeById = (id: string) =>
  volumes.getVolume({ id, id_only: true }).pipe(
    Effect.map((v) => (isLive(v) ? v : undefined)),
    Effect.catchTag("NotFound", () => Effect.undefined),
  );

/** A protected volume is in `error`; recovering it would delete it. */
export class ProtectedVolumeErrored extends Data.TaggedError("Daytona.ProtectedVolumeErrored")<{
  readonly volumeId: string;
}> {
  override get message() {
    return `Daytona volume ${this.volumeId} is in error and protected from deletion; delete it yourself or lift the protection`;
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
        // `GET /volumes` answers `Gone` on current deployments; search is the list.
        const all = yield* volumes.searchVolumes.items({}).pipe(Stream.runCollect);
        return Array.from(all).filter(isLive).map(toVolumeAttributes);
      }),
      diff: Effect.fn(function* ({ id, olds, news, output }) {
        yield* rejectV0State("Daytona.Volume", output, "type");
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
        // A secret's name is stable, so a pending credentials secret means it is
        // being created or replaced: create the volume again with it.
        const credentials = props.bucket?.credentials;
        const bucketChanged =
          olds !== undefined &&
          (isResolved(props.bucket)
            ? !deepEqual(comparableBucket(props.bucket), comparableBucket(olds.bucket))
            : credentials !== undefined &&
              (parentPending(credentials.accessKeySecret) ||
                parentPending(credentials.secretKeySecret)));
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
        yield* rejectV0State("Daytona.Volume", output, "type");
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
        yield* rejectV0State("Daytona.Volume", output, "type");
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
        yield* rejectV0State("Daytona.Volume", output, "type");
        yield* deleteVolumeById(output.volumeId);
      }),
    }),
  );
