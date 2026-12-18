import * as Binding from "alchemy/Binding";
import type { Input } from "alchemy/Input";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import type { BoundVolume, GcpIamGrant } from "../Host.ts";

/**
 * Shared deploy-time scaffolding for the `Mount*` bindings
 * (`GCP.Storage.MountBucket`, `GCP.Run.MountInMemoryVolume`, …).
 *
 * NOT exported from `index.ts`.
 */

/** The hosts whose main container can mount a Cloud Run volume. */
const MOUNT_HOSTS = new Set(["GCP.Run.Service", "GCP.Run.Job", "GCP.Run.WorkerPool"]);

/** A `Mount*` binding was used in a host that can't mount Cloud Run volumes. */
export class MountHostUnsupported extends Data.TaggedError("GCP.MountHostUnsupported")<{
  binding: string;
  hostType: string;
  hostId: string;
}> {
  override get message() {
    return `${this.binding} mounts a Cloud Run volume, so it needs a GCP.Run.Service, GCP.Run.Job or GCP.Run.WorkerPool host, not ${this.hostType} ${this.hostId}.`;
  }
}

type MountHost = {
  Type: string;
  LogicalId: string;
  bind: (
    label: TemplateStringsArray,
    ...args: unknown[]
  ) => (data: { iam?: Input<GcpIamGrant>[]; volumes: Input<BoundVolume>[] }) => Effect.Effect<void>;
};

/**
 * Attach a volume (and the IAM its source needs) to the Cloud Run host
 * running this program. Without a host (a deploy-time script) it does
 * nothing.
 */
export const bindMount = Effect.fn(function* (options: {
  binding: string;
  target: unknown;
  volume: Input<BoundVolume>;
  iam?: Input<GcpIamGrant>[];
}) {
  const host = (yield* Binding.Host) as MountHost | undefined;
  if (host === undefined) return;
  if (!MOUNT_HOSTS.has(host.Type)) {
    return yield* Effect.die(
      new MountHostUnsupported({
        binding: options.binding,
        hostType: host.Type,
        hostId: host.LogicalId,
      }),
    );
  }
  yield* host.bind`Allow(${host}, ${options.binding}(${options.target}))`({
    iam: options.iam,
    volumes: [options.volume],
  });
});
