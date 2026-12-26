import * as volumes from "@distilled.cloud/daytona/v2/volumes";
import { reveal } from "alchemy/Util/Redaction";
import * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import type { MountableVolume } from "../MountVolume.ts";
import type { VolumeAttributes, VolumeBucketOptions, VolumeSecretRef } from "../Volume.ts";
import { resolved, type Ref } from "./Ref.ts";
import { waitForStatus, waitUntilGone } from "./Wait.ts";

export const toVolumeAttributes = (v: volumes.Volume): VolumeAttributes => ({
  volumeId: v.id,
  name: v.name,
  type: v.type,
  status: v.status,
  sizeGib: v.size_gib ?? undefined,
  createdAt: v.created_at,
  updatedAt: v.updated_at,
});

export const isLive = (v: volumes.Volume) => v.status !== "deleted" && v.status !== "deleting";

export const getVolume = (idOrName: string) =>
  volumes.getVolume({ id: idOrName }).pipe(
    Effect.map((v) => (isLive(v) ? v : undefined)),
    Effect.catchTag("NotFound", () => Effect.undefined),
  );

export const waitForVolume = (id: string) =>
  waitForStatus({
    kind: "volume",
    id,
    observe: volumes.getVolume({ id, id_only: true }),
    want: ["ready"],
    fail: ["error", "deleted"],
    reason: (v) => v.error,
  });

const resolveSecretName = (
  ref: Ref<VolumeSecretRef> | string | Redacted.Redacted<string> | undefined,
): string | undefined => {
  if (ref === undefined) return undefined;
  if (typeof ref === "string") return ref;
  if (typeof ref === "object" && ref !== null && "name" in ref) {
    return resolved(ref as Ref<VolumeSecretRef>).name;
  }
  // A secret's name, not its value: Daytona wants it as plain text.
  return reveal(ref as Redacted.Redacted<string>);
};

export const toBucketRequest = (
  bucket: VolumeBucketOptions | undefined,
): volumes.BucketOptions | undefined => {
  if (bucket === undefined) return undefined;
  return {
    name: bucket.name,
    origin: bucket.origin,
    endpoint: bucket.endpoint,
    region: bucket.region,
    prefix: bucket.prefix,
    path_style: bucket.pathStyle,
    credentials: bucket.credentials
      ? {
          access_key_secret: resolveSecretName(bucket.credentials.accessKeySecret),
          secret_key_secret: resolveSecretName(bucket.credentials.secretKeySecret),
          role_arn: bucket.credentials.roleArn,
        }
      : undefined,
  };
};

export const ensureVolume = Effect.fn(function* (input: {
  readonly name: string;
  readonly type?: volumes.VolumeType;
  readonly sizeGib?: number;
  readonly bucket?: volumes.BucketOptions;
  /** When false, a `Conflict` error is re-thrown rather than adopting an existing volume. */
  readonly adoptOnConflict?: boolean;
}) {
  const existing = input.adoptOnConflict === false ? undefined : yield* getVolume(input.name);
  const volume =
    existing ??
    (yield* volumes
      .createVolume({
        name: input.name,
        type: input.type,
        size_gib: input.sizeGib,
        bucket: input.bucket,
      })
      .pipe(
        Effect.catchTag("Conflict", (err) =>
          input.adoptOnConflict === false
            ? Effect.fail(err)
            : getVolume(input.name).pipe(
                Effect.flatMap((found) =>
                  found !== undefined ? Effect.succeed(found) : Effect.fail(err),
                ),
              ),
        ),
      ));
  return volume.status === "ready" ? volume : yield* waitForVolume(volume.id);
});

export const deleteVolumeById = Effect.fn(function* (
  id: string,
  options: { readonly wait: boolean } = { wait: true },
) {
  yield* volumes.deleteVolume({ id, id_only: true }).pipe(
    Effect.catchTag("NotFound", () => Effect.void),
    Effect.retry({
      while: (e) => options.wait && (e._tag === "Conflict" || e._tag === "BucketNotEmpty"),
      schedule: Schedule.spaced("5 seconds"),
      times: 10,
    }),
  );
  if (!options.wait) return;
  // Poll raw `getVolume` (not `isLive`-filtered) so `deleting` does not exit early before the name is released.
  yield* waitUntilGone(
    "volume",
    id,
    volumes.getVolume({ id, id_only: true }).pipe(
      Effect.map((v) => v.status !== "deleted"),
      Effect.catchTag("NotFound", () => Effect.succeed(false)),
    ),
  );
});

/** Resolve the volume ID behind a mount entry. */
export const volumeIdOf = (volume: MountableVolume) =>
  typeof volume.volumeId === "string" ? Effect.succeed(volume.volumeId) : volume.volumeId;
