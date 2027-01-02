/**
 * `AI.Sandboxes` on Daytona.
 *
 * @module
 */
import * as Daytona from "@alchemy.run/daytona";
import * as Binding from "alchemy/Binding";
import * as Output from "alchemy/Output";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import { createInternalTags } from "alchemy/Tags";
import { sha256 } from "alchemy/Util/sha256";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { mountWorkspaces, WorkspaceUnsupported } from "../internal/workspaces.ts";
import { Sandboxes as SandboxesService } from "../Sandbox.ts";
import { makeDaytonaSandboxes } from "./internal.ts";

const USE = { platform: "AIDaytona.Sandboxes" };

/**
 * Bind a short, stack/stage/host/base/namespace-scoped prefix into the host
 * environment so two stacks, stages, or sandboxes Layers sharing a Daytona
 * project never collide on sandbox or snapshot names, while staying stable
 * when the base image is rebuilt.
 */
const bindScopePrefix = (baseLogicalId: string, namespace: string | undefined) =>
  Effect.gen(function* () {
    const host = yield* Binding.Host;
    const hostId = host?.LogicalId ?? "";
    const ns = namespace ?? "";
    const prefix = Output.fromEffect(
      Effect.gen(function* () {
        const tags = yield* createInternalTags(hostId);
        const hex = yield* sha256(
          `${tags["alchemy::stack"]}\0${tags["alchemy::stage"]}\0${hostId}\0${baseLogicalId}\0${ns}`,
        );
        return `ws-${hex.slice(0, 8)}-`;
      }),
    ) as unknown as {
      bind(key: string): Effect.Effect<Effect.Effect<string, never, RuntimeContext>>;
    };
    const bindKey = ns
      ? `${hostId}${baseLogicalId}${ns}DaytonaScopePrefix`
      : `${hostId}${baseLogicalId}DaytonaScopePrefix`;
    return yield* prefix.bind(bindKey);
  });

/** Options of {@link Sandboxes}. */
export interface SandboxesOptions {
  /**
   * How long a sandbox may be idle before Daytona suspends it.
   * @default "15 minutes"
   */
  readonly idleTimeout?: Duration.Input;
  /**
   * The longest a sandbox runs, counted from each start or resume, before
   * Daytona suspends it. Daytona can't turn this off.
   * @default "8 hours"
   */
  readonly timeout?: Duration.Input;
  /**
   * How `suspend` and Daytona's timeouts put an idle sandbox to sleep when it
   * stays in the project: `"stop"` stops the VM and keeps its disk (~0.7 s
   * start); `"pause"` keeps memory and running processes (~2.5 s resume).
   * Daytona forbids pausing a sandbox with a volume mounted, so `"pause"`
   * cannot be paired with `AIDaytona.VolumeWorkspaces`.
   * @default "stop"
   */
  readonly suspend?: "stop" | "pause";
  /**
   * Optional namespace folded into the sandbox and snapshot name prefix. Set
   * distinct namespaces when two Durable Object classes on the same Worker
   * share one `base` resource and may use identical session keys.
   */
  readonly namespace?: string;
}

/**
 * Run a harness's sandboxes on Daytona, each booted from a `Daytona.Image` or
 * restored from a pre-baked `Daytona.Snapshot`. A sandbox is found by its
 * stack-scoped key (a `name` label), `open` starts or resumes a suspended
 * one, and `suspend` stops (or pauses, with `suspend: "pause"`) it.
 *
 * Provide `AIDaytona.VolumeWorkspaces` to keep each sandbox's files on a
 * Daytona volume isolated by its own `subpath`, or
 * `AIDaytona.SnapshotWorkspaces` to capture full memory + disk snapshots on
 * `suspend` and delete idle sandboxes.
 *
 * **Example:** Sandboxes from an image
 * ```typescript
 * import * as AI from "@alchemy.run/ai";
 * import * as AIDaytona from "@alchemy.run/ai/Daytona";
 * import * as Daytona from "@alchemy.run/daytona";
 * import * as Layer from "effect/Layer";
 *
 * export const Sandboxes = AIDaytona.Sandboxes(
 *   Daytona.Image("Base", { image: "node:22-bookworm" }),
 * ).pipe(Layer.provide(AI.EphemeralWorkspaces));
 * ```
 *
 * @layer
 * @provides AI.Sandboxes
 * @peer @alchemy.run/daytona
 */
export const Sandboxes = <E, R>(
  base: Effect.Effect<Daytona.Image | Daytona.Snapshot, E, R>,
  options: SandboxesOptions = {},
) =>
  Layer.effect(
    SandboxesService,
    Effect.gen(function* () {
      const source = yield* base;
      const isSnapshotBase = source.Type === "Daytona.Snapshots.Snapshot";
      // What a sandbox boots from is what its workspaces mount on.
      const workspaces = yield* mountWorkspaces(USE, source);
      // Daytona mounts a volume only as it creates a sandbox.
      const mounts = workspaces.mounts?.entries as ReadonlyArray<Daytona.VolumeMount> | undefined;
      const suspendAction = options.suspend ?? "stop";

      if (isSnapshotBase && mounts !== undefined) {
        return yield* Effect.die(
          new WorkspaceUnsupported({
            message:
              "AIDaytona.Sandboxes booting from a Daytona.Snapshot cannot use AIDaytona.VolumeWorkspaces: Daytona forbids mounting volumes on a snapshot restore. Boot from a Daytona.Image, or use AI.EphemeralWorkspaces or AIDaytona.SnapshotWorkspaces.",
          }),
        );
      }
      if (suspendAction === "pause" && mounts !== undefined) {
        return yield* Effect.die(
          new WorkspaceUnsupported({
            message:
              'AIDaytona.Sandboxes with suspend: "pause" cannot use AIDaytona.VolumeWorkspaces: Daytona forbids pausing a sandbox with a volume mounted. Use suspend: "stop", AI.EphemeralWorkspaces, or AIDaytona.SnapshotWorkspaces.',
          }),
        );
      }

      const sandboxes = yield* Daytona.CreateSandbox(source);
      // Only mint a Snapshots API key when SnapshotWorkspaces is provided.
      const snaps = workspaces.native === undefined ? undefined : yield* Daytona.CreateSnapshot();
      const scopePrefix = yield* bindScopePrefix(source.LogicalId, options.namespace);

      return makeDaytonaSandboxes({
        sandboxes,
        snaps,
        workspaces,
        mounts,
        isSnapshotBase,
        suspendAction,
        lifecyclePolicy: {
          idleTimeout: options.idleTimeout ?? "15 minutes",
          onIdleTimeout: suspendAction,
          timeout: options.timeout ?? "8 hours",
          onTimeout: suspendAction,
        },
        scopePrefix,
      });
    }),
  ).pipe(Layer.provide(Layer.mergeAll(Daytona.CreateSandboxHttp, Daytona.CreateSnapshotHttp)));
