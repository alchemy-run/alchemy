/**
 * `AI.Sandboxes` on Boat.
 *
 * @module
 */
import * as Boat from "@alchemy.run/boat";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { mountWorkspaces, openWorkspace, removeWorkspace } from "../internal/workspaces.ts";
import { Sandboxes as SandboxesService } from "../Sandbox.ts";

const USE = { platform: "AIBoat.Sandboxes" };

/** Options of {@link Sandboxes}. */
export interface SandboxesOptions {
  /**
   * The size of each sandbox.
   * @default "small"
   */
  readonly type?: NonNullable<Parameters<Boat.SandboxesClient["create"]>[0]>["type"];
  /**
   * How long a sandbox runs after its last use before Boat stops it and saves its disk.
   * @default "10 minutes"
   */
  readonly autoStop?: NonNullable<Parameters<Boat.SandboxesClient["create"]>[0]>["autoStop"];
}

/**
 * Run a harness's sandboxes on Boat, each started from `base`. A sandbox is
 * found again by a `key` label, and `suspend` stops it and keeps its disk.
 * New sandboxes get none of your account's environments.
 *
 * **Example:** Sandboxes from a snapshot
 * ```typescript
 * import * as AIBoat from "@alchemy.run/ai/Boat";
 * import * as Boat from "@alchemy.run/boat";
 *
 * export const Sandbox = AIBoat.Sandboxes(
 *   Boat.Snapshot("Base", { run: ["npm install --global pnpm"] }),
 * );
 * ```
 *
 * @layer
 * @provides AI.Sandboxes
 * @peer @alchemy.run/boat
 */
export const Sandboxes = <E, R>(
  base: Effect.Effect<Boat.Snapshot, E, R>,
  options: SandboxesOptions = {},
) => {
  const autoStop = options.autoStop ?? "10 minutes";
  return Layer.effect(
    SandboxesService,
    Effect.gen(function* () {
      const snapshot = yield* base;
      // What a sandbox starts from is what its workspaces mount on.
      const workspaces = yield* mountWorkspaces(USE, snapshot);
      const sandboxes = yield* Boat.CreateSandbox(snapshot);
      const find = (key: string) => sandboxes.list({ labels: { key } });

      return {
        open: Effect.fn(function* (key) {
          const [existing] = yield* find(key);
          if (existing === undefined) {
            const created = yield* sandboxes.create({
              type: options.type ?? "small",
              noEnv: true,
              autoStop,
              labels: { key },
            });
            return yield* openWorkspace(workspaces, key, created, USE);
          }
          const sandbox = yield* sandboxes.connect(existing.id);
          yield* sandbox.resume({ autoStop });
          return yield* openWorkspace(workspaces, key, sandbox, USE);
        }),
        suspend: Effect.fn(function* (key) {
          const [existing] = yield* find(key);
          if (existing === undefined) return;
          const sandbox = yield* sandboxes.connect(existing.id);
          yield* sandbox.stop();
        }),
        remove: Effect.fn(function* (key) {
          const found = yield* find(key);
          if (workspaces.lasting && found[0] !== undefined) {
            const sandbox = yield* sandboxes.connect(found[0].id);
            yield* sandbox.resume({ autoStop });
            yield* removeWorkspace(workspaces, key, Effect.succeed(sandbox));
          }
          yield* Effect.forEach(found, (sandbox) => sandboxes.delete(sandbox.id));
        }),
      };
    }),
  ).pipe(Layer.provide(Boat.CreateSandboxHttp));
};
