import type * as volumes from "@distilled.cloud/daytona/v2/volumes";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Data from "effect/Data";
import type * as Effect from "effect/Effect";
import type { StateFailed, StateTimeout } from "./internal/Wait.ts";
import type { VolumeAttributes, VolumeBucketOptions } from "./Volume.ts";

/** A name outside the binding's configured `prefix`. */
export class NameOutsidePrefix extends Data.TaggedError("DaytonaV2.NameOutsidePrefix")<{
  readonly objectName: string;
  readonly prefix: string;
}> {
  override get message() {
    return `${this.objectName} must start with ${this.prefix}: the binding only manages names with that prefix`;
  }
}

export interface CreateVolumeInput {
  /** Project-unique volume name. */
  readonly name: string;
  /** `"disk"` (default) or `"bucket"`. */
  readonly type?: volumes.VolumeType;
  /** Disk capacity in GiB (disk volumes only). */
  readonly sizeGib?: number;
  /** External S3 bucket settings (bucket volumes only). */
  readonly bucket?: VolumeBucketOptions;
}

export interface CreateVolumeClient {
  /** Return the volume named `name`, creating and waiting until ready if missing. */
  getOrCreate(
    input: CreateVolumeInput,
  ): Effect.Effect<
    VolumeAttributes,
    | volumes.CreateVolumeError
    | volumes.GetVolumeError
    | StateTimeout
    | StateFailed
    | NameOutsidePrefix,
    RuntimeContext
  >;
  /** Fetch a volume by ID or name, or `undefined`. */
  get(
    idOrName: string,
  ): Effect.Effect<VolumeAttributes | undefined, volumes.GetVolumeError, RuntimeContext>;
  /**
   * List the project's volumes (within `prefix`, when set). Backed by volume
   * search, so a volume created or deleted a moment ago may not show yet.
   */
  list(): Effect.Effect<VolumeAttributes[], volumes.SearchVolumesError, RuntimeContext>;
  /** Search volumes with filters. */
  search(
    input?: volumes.SearchVolumesRequest,
  ): Effect.Effect<
    volumes.VolumeSearchPage,
    volumes.SearchVolumesError | NameOutsidePrefix,
    RuntimeContext
  >;
  /** Delete a volume by ID or name. Deleting a missing volume succeeds. */
  delete(
    idOrName: string,
  ): Effect.Effect<
    void,
    volumes.DeleteVolumeError | volumes.GetVolumeError | StateTimeout | NameOutsidePrefix,
    RuntimeContext
  >;
}

export interface CreateVolumeOptions {
  /** Every name the binding creates must start with this prefix. */
  readonly prefix?: string;
}

/**
 * Create, search, and delete Daytona v2 disk or bucket volumes at runtime
 * from any host (e.g. one persistent home volume per user).
 *
 * Mints a project-wide {@link ProjectApiKey} with `read:volumes`,
 * `write:volumes`, and `delete:volumes`. Daytona v2 signs no workload identity
 * a host could federate with, so the host gets its own key, kept `Redacted`
 * in its environment. Volumes created at runtime are not deleted when the
 * stack is destroyed.
 *
 * A sandbox with a volume mounted can't be paused or snapshotted, and a
 * volume can't be deleted while a sandbox mounts it.
 *
 * ### Per-User Persistent Volume
 * **Example:** A Worker that mounts each user's disk volume into their sandbox
 * ```typescript
 * import { Base } from "./images.ts";
 *
 * export default class Api extends Cloudflare.Worker<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     // init
 *     const volumes = yield* DaytonaV2.CreateVolume({ prefix: "user-" });
 *     const sandboxes = yield* DaytonaV2.CreateSandbox(Base);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         // runtime
 *         const request = yield* HttpServerRequest;
 *         const userId = request.headers["x-user-id"] ?? "anonymous";
 *         const home = yield* volumes.getOrCreate({ name: `user-${userId}`, sizeGib: 20 });
 *         const box = yield* sandboxes.create({
 *           mounts: [{ volume: home, path: "/home/daytona/work" }],
 *         });
 *         return yield* HttpServerResponse.json({ sandboxId: box.sandboxId });
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Layer.mergeAll(DaytonaV2.CreateVolumeHttp, DaytonaV2.CreateSandboxHttp))),
 * ) {}
 * ```
 *
 * ### Bucket Volumes
 * **Example:** A Daytona-managed bucket per tenant
 * ```typescript
 * // init
 * const volumes = yield* DaytonaV2.CreateVolume({ prefix: "user-" });
 * // runtime: omit `bucket` for a Daytona-managed bucket
 * const tenantId = "acme";
 * const files = yield* volumes.getOrCreate({ name: `user-${tenantId}-files`, type: "bucket" });
 * ```
 *
 * ### Deleting a User's Volume
 * **Example:** Delete the sandbox first, then the volume
 * ```typescript
 * // init
 * const volumes = yield* DaytonaV2.CreateVolume({ prefix: "user-" });
 * const sandboxes = yield* DaytonaV2.CreateSandbox();
 * // runtime: `delete` succeeds when the volume is already gone
 * const userId = "alice";
 * const sandboxId = "sbx_123"; // the sandbox that mounts `user-alice`
 * yield* sandboxes.delete(sandboxId);
 * yield* volumes.delete(`user-${userId}`);
 * ```
 *
 * @binding
 * @product Volume
 */
export interface CreateVolume extends Binding.Service<
  CreateVolume,
  "DaytonaV2.CreateVolume",
  (options?: CreateVolumeOptions) => Effect.Effect<CreateVolumeClient>
> {}

export const CreateVolume = Binding.Service<CreateVolume>("DaytonaV2.CreateVolume");
