/**
 * `AI.Sandboxes` on Daytona.
 *
 * @module
 */
import * as Daytona from "@alchemy.run/daytona";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { Sandboxes as SandboxesService } from "../Sandbox.ts";
import { mountWorkspaces, openWorkspace, removeWorkspace } from "../Workspaces.ts";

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
 * `suspend` stops it and keeps its disk.
 *
 * **Example:** Sandboxes from an image
 * ```typescript
 * import * as AIDaytona from "@alchemy.run/ai/Daytona";
 * import * as Daytona from "@alchemy.run/daytona";
 *
 * export const Sandbox = AIDaytona.Sandboxes(
 *   Daytona.Image("Base", { image: "node:22-bookworm" }),
 * );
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
      const workspaces = yield* mountWorkspaces(image);
      const sandboxes = yield* Daytona.CreateSandbox(image);

      // `open` finds a key's sandbox through `getOrCreate`; `suspend` and
      // `remove` use the same lookup (`find`: the `name` label and the actual
      // name, judged by the current record).
      return {
        open: (key) =>
          sandboxes
            .getOrCreate(key, {
              persistent: true,
              lifecyclePolicy: {
                idleTimeout: options.idleTimeout ?? "15 minutes",
                onIdleTimeout: "stop",
                timeout: options.timeout ?? "8 hours",
                onTimeout: "stop",
              },
            })
            .pipe(Effect.flatMap((sandbox) => openWorkspace(workspaces, key, sandbox, USE))),
        suspend: Effect.fn(function* (key) {
          const found = yield* sandboxes.find(key);
          if (found?.status === "running") yield* found.sandbox.stopSandbox();
        }),
        remove: Effect.fn(function* (key) {
          // A failed sandbox never runs again, but it's still there to delete.
          const found = yield* sandboxes.find(key, { includeFailed: true });
          if (found === undefined) return;
          // A workspace that outlives the sandbox is deleted from inside it,
          // which a failed sandbox can't run.
          if (workspaces.lasting && found.status !== "failed") {
            if (found.status !== "running") yield* found.sandbox.startSandbox();
            yield* removeWorkspace(workspaces, key, Effect.succeed(found.sandbox));
          }
          yield* sandboxes.delete(found.sandbox.sandboxId);
        }),
      };
    }),
  ).pipe(Layer.provide(Daytona.CreateSandboxHttp));
