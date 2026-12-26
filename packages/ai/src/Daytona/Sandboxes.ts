/**
 * `AI.Sandboxes` on Daytona.
 *
 * @module
 */
import * as Daytona from "@alchemy.run/daytona";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { mountWorkspaces, openWorkspace, removeWorkspace } from "../internal/workspaces.ts";
import { Sandboxes as SandboxesService } from "../Sandbox.ts";

const USE = { platform: "AIDaytona.Sandboxes" };

/** Options of {@link Sandboxes}. */
export interface SandboxesOptions {
  /**
   * How long a sandbox may be idle before Daytona stops it, keeping its disk.
   * @default "15 minutes"
   */
  readonly idleTimeout?: Duration.Input;
  /**
   * The longest a sandbox runs, counted from each start, before Daytona stops
   * it. Daytona can't turn this off.
   * @default "8 hours"
   */
  readonly timeout?: Duration.Input;
}

/**
 * Run a harness's sandboxes on Daytona, each booted from `base`. A sandbox is
 * found by its key (a `name` label), `open` starts a stopped one again, and
 * `suspend` stops it and keeps its disk. Provide `AIDaytona.VolumeWorkspaces`
 * to keep a sandbox's files when the sandbox itself is deleted.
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
  base: Effect.Effect<Daytona.Image, E, R>,
  options: SandboxesOptions = {},
) =>
  Layer.effect(
    SandboxesService,
    Effect.gen(function* () {
      const image = yield* base;
      // What a sandbox boots from is what its workspaces mount on.
      const workspaces = yield* mountWorkspaces(USE, image);
      const sandboxes = yield* Daytona.CreateSandbox(image);
      // Daytona mounts a volume only as it creates a sandbox.
      const mounts = workspaces.mounts?.entries as ReadonlyArray<Daytona.VolumeMount> | undefined;

      /** The key's sandbox, running: the one there is, or a new one. */
      const running = (key: string) =>
        sandboxes.getOrCreate(key, {
          persistent: true,
          mounts,
          lifecyclePolicy: {
            idleTimeout: options.idleTimeout ?? "15 minutes",
            onIdleTimeout: "stop",
            timeout: options.timeout ?? "8 hours",
            onTimeout: "stop",
          },
        });

      return {
        open: (key) =>
          Effect.flatMap(running(key), (sandbox) => openWorkspace(workspaces, key, sandbox)),
        suspend: Effect.fn(function* (key) {
          const found = yield* sandboxes.find(key);
          if (found?.status === "running") yield* found.sandbox.stopSandbox();
        }),
        remove: Effect.fn(function* (key) {
          // A failed sandbox never runs again, but it's still there to delete.
          const found = yield* sandboxes.find(key, { includeFailed: true });
          const failed = found?.status === "failed";
          if (found !== undefined && (failed || !workspaces.lasting)) {
            yield* sandboxes.delete(found.sandbox.sandboxId);
          }
          if (!workspaces.lasting) return;
          // The workspace outlives the sandbox, so one that is gone or failed
          // is made again to empty it.
          const sandbox = yield* running(key);
          yield* removeWorkspace(workspaces, key, Effect.succeed(sandbox));
          yield* sandboxes.delete(sandbox.sandboxId);
        }),
      };
    }),
  ).pipe(Layer.provide(Daytona.CreateSandboxHttp));
