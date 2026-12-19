/**
 * `AI.Sandboxes` on Amazon ECS.
 *
 * @module
 */
import * as ECS from "@alchemy.run/aws/ECS";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { mountWorkspaces, openWorkspace, removeWorkspace } from "../internal/workspaces.ts";
import { Sandboxes as SandboxesService } from "../Sandbox.ts";

const USE = { platform: "AIAWS.EcsSandboxes" };

/** Options of {@link EcsSandboxes}. */
export interface EcsSandboxesOptions {
  /**
   * How long a sandbox runs after its last command before ECS stops it.
   * @default "10 minutes"
   */
  readonly idleTimeout?: Duration.Input;
  /**
   * How long to wait for a new sandbox to start. The first one waits for ECS
   * to launch an instance.
   * @default "4 minutes"
   */
  readonly startTimeout?: Duration.Input;
}

/**
 * Run a harness's sandboxes on Amazon ECS: each is one run of `task` on
 * `capacity`, found again by its `key` tag. The host is granted what
 * `AWS.ECS.CreateSandbox` needs and reaches a sandbox at its private
 * address, so a Lambda host is attached to the capacity's subnets.
 *
 * A task's disk goes when the task stops, so `suspend` does nothing unless
 * the workspaces last. With ones that do (`AIAWS.EfsWorkspaces`), `suspend`
 * stops the task, which stops paying for it, and the next `open` starts a
 * new one with the same files. The workspace is mounted on `task`: EFS
 * needs a mount target in each of the capacity's subnets.
 *
 * **Example:** Sandboxes from an image, keeping nothing
 * ```typescript
 * import * as AI from "@alchemy.run/ai";
 * import * as AIAWS from "@alchemy.run/ai/AWS";
 * import * as AWS from "@alchemy.run/aws";
 * import * as Layer from "effect/Layer";
 * import { Capacity } from "./Capacity.ts";
 *
 * const Base = AWS.ECS.Task("Base", {
 *   image: "node:22-bookworm",
 *   cpu: 1024,
 *   memory: 2048,
 *   isolation: "isolated",
 * });
 *
 * export const Sandboxes = AIAWS.EcsSandboxes(Capacity, Base).pipe(
 *   Layer.provide(AI.EphemeralWorkspaces),
 * );
 * ```
 *
 * **Example:** Sandboxes whose files outlive their task
 * ```typescript
 * import * as AIAWS from "@alchemy.run/ai/AWS";
 * import * as Layer from "effect/Layer";
 * import { Base, Capacity } from "./Capacity.ts";
 * import { Root } from "./Files.ts"; // an AWS.EFS.AccessPoint
 *
 * export const Sandboxes = AIAWS.EcsSandboxes(Capacity, Base).pipe(
 *   Layer.provide(AIAWS.EfsWorkspaces(Root)),
 * );
 * ```
 *
 * @layer
 * @provides AI.Sandboxes
 * @peer @alchemy.run/aws
 */
export const EcsSandboxes = <E, R, E2, R2>(
  capacity: Effect.Effect<ECS.CapacityProvider, E, R>,
  task: Effect.Effect<ECS.Task, E2, R2>,
  options: EcsSandboxesOptions = {},
) =>
  Layer.effect(
    SandboxesService,
    Effect.gen(function* () {
      const base = yield* task;
      // The sandboxes are runs of the task: their workspaces mount on it.
      const workspaces = yield* mountWorkspaces(USE, base);
      const sandboxes = yield* ECS.CreateSandbox(yield* capacity, base);
      const find = (key: string) => sandboxes.list({ tags: { key } });
      const running = Effect.fn(function* (key: string) {
        const found = yield* find(key);
        return found.find((each) => each.status === "RUNNING");
      });

      return {
        open: Effect.fn(function* (key) {
          const existing = yield* running(key);
          const sandbox =
            existing === undefined
              ? yield* sandboxes.create({
                  tags: { key },
                  idleTimeout: options.idleTimeout ?? "10 minutes",
                  startTimeout: options.startTimeout ?? "4 minutes",
                })
              : yield* sandboxes.connect(existing.taskArn);
          return yield* openWorkspace(workspaces, key, sandbox, USE);
        }),
        // Without a workspace that lasts, stopping a task would take its files with it.
        suspend: Effect.fn(function* (key) {
          if (!workspaces.lasting) return;
          const existing = yield* running(key);
          if (existing === undefined) return;
          yield* (yield* sandboxes.connect(existing.taskArn)).kill();
        }),
        remove: Effect.fn(function* (key) {
          const existing = yield* running(key);
          if (existing === undefined) {
            // The workspace outlives its task: one is started to empty it.
            if (!workspaces.lasting) return;
            const sandbox = yield* sandboxes.create({
              tags: { key },
              startTimeout: options.startTimeout ?? "4 minutes",
            });
            yield* removeWorkspace(workspaces, key, Effect.succeed(sandbox));
            return yield* sandbox.kill();
          }
          const sandbox = yield* sandboxes.connect(existing.taskArn);
          yield* removeWorkspace(workspaces, key, Effect.succeed(sandbox));
          yield* sandbox.kill();
        }),
      };
    }),
  ).pipe(Layer.provide(ECS.CreateSandboxHttp));
