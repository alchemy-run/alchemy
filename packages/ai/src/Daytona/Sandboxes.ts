/**
 * `AI.Sandboxes` on Daytona.
 *
 * @module
 */
import * as Daytona from "@alchemy.run/daytona";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import { mountWorkspaces, openWorkspace, removeWorkspace } from "../internal/workspaces.ts";
import { Sandboxes as SandboxesService } from "../Sandbox.ts";

const USE = { platform: "AIDaytona.Sandboxes" };

/** Options of {@link Sandboxes}. */
export interface SandboxesOptions {
  /**
   * Minutes a sandbox may be idle before Daytona stops it, keeping its disk.
   * @default 15
   */
  readonly autoStopInterval?: number;
  /**
   * Minutes a sandbox may stay stopped before Daytona deletes it.
   * @default 1440
   */
  readonly autoDeleteInterval?: number;
}

/**
 * Run a harness's sandboxes on Daytona, each started from `base`. A sandbox
 * is named by its key, and `suspend` stops it and keeps its disk until
 * `autoDeleteInterval` deletes it. Provide `AIDaytona.VolumeWorkspaces` to
 * keep a sandbox's files past that.
 *
 * **Example:** Sandboxes from a snapshot
 * ```typescript
 * import * as AI from "@alchemy.run/ai";
 * import * as AIDaytona from "@alchemy.run/ai/Daytona";
 * import * as Daytona from "@alchemy.run/daytona";
 * import * as Layer from "effect/Layer";
 *
 * export const Sandboxes = AIDaytona.Sandboxes(
 *   Daytona.Snapshot("Base", { image: "node:22-bookworm", cpu: 1, memory: 1, disk: 3 }),
 * ).pipe(Layer.provide(AI.EphemeralWorkspaces));
 * ```
 *
 * @layer
 * @provides AI.Sandboxes
 * @peer @alchemy.run/daytona
 */
export const Sandboxes = <E, R>(
  base: Effect.Effect<Daytona.Snapshot, E, R>,
  options: SandboxesOptions = {},
) =>
  Layer.effect(
    SandboxesService,
    Effect.gen(function* () {
      const snapshot = yield* base;
      // What a sandbox starts from is what its workspaces mount on.
      const workspaces = yield* mountWorkspaces(USE, snapshot);
      const sandboxes = yield* Daytona.CreateSandbox(snapshot);
      // Daytona mounts a volume only as it creates a sandbox.
      const mounts = workspaces.mounts?.entries as ReadonlyArray<Daytona.VolumeMount> | undefined;
      const create = (key: string) =>
        sandboxes.create({
          name: key,
          mounts,
          autoStopInterval: options.autoStopInterval ?? 15,
          autoDeleteInterval: options.autoDeleteInterval ?? 24 * 60,
        });

      return {
        open: (key) =>
          Effect.gen(function* () {
            const existing = yield* sandboxes.get(key);
            if (existing === undefined) return yield* create(key);
            yield* existing.startSandbox();
            return existing;
          }).pipe(
            // A removed sandbox keeps its name until Daytona has destroyed it,
            // and another caller may have just created it: look again.
            Effect.retry({
              while: (error) => error._tag === "SandboxAlreadyExists",
              schedule: Schedule.spaced("1 second"),
              times: 60,
            }),
            Effect.flatMap((sandbox) => openWorkspace(workspaces, key, sandbox)),
          ),
        suspend: Effect.fn(function* (key) {
          const existing = yield* sandboxes.get(key);
          if (existing === undefined) return;
          const { state } = yield* existing.getSandbox();
          if (state === "started") yield* existing.stopSandbox();
        }),
        remove: Effect.fn(function* (key) {
          if (workspaces.lasting) {
            // The workspace outlives the sandbox, so a sandbox Daytona has
            // already deleted is made again to empty it.
            const existing = yield* sandboxes.get(key);
            if (existing !== undefined) yield* existing.startSandbox();
            yield* removeWorkspace(
              workspaces,
              key,
              existing === undefined ? create(key) : Effect.succeed(existing),
            );
          }
          yield* sandboxes.delete(key);
        }),
      };
    }),
  ).pipe(Layer.provide(Daytona.CreateSandboxHttp));
