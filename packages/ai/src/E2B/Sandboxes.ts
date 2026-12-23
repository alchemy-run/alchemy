/**
 * `AI.Sandboxes` on E2B.
 *
 * @module
 */
import * as E2B from "@alchemy.run/e2b";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { mountWorkspaces, openWorkspace, removeWorkspace } from "../internal/workspaces.ts";
import { Sandboxes as SandboxesService } from "../Sandbox.ts";

const USE = { platform: "AIE2B.Sandboxes" };

/** Options of {@link Sandboxes}. */
export interface SandboxesOptions {
  /**
   * Seconds a sandbox runs after its last use before E2B kills it.
   * @default 600
   */
  readonly timeout?: number;
}

/**
 * Run a harness's sandboxes on E2B, each started from `base`. A sandbox is
 * found again by its `key` metadata, and `suspend` pauses it, keeping its
 * memory and files. A sandbox E2B kills after `timeout` loses them: provide
 * `AIE2B.VolumeWorkspaces` to keep its files past that.
 *
 * **Example:** Sandboxes from a template
 * ```typescript
 * import * as AI from "@alchemy.run/ai";
 * import * as AIE2B from "@alchemy.run/ai/E2B";
 * import * as E2B from "@alchemy.run/e2b";
 * import * as Layer from "effect/Layer";
 *
 * export const Sandboxes = AIE2B.Sandboxes(
 *   E2B.Template("Base", { image: "node:22-bookworm" }),
 * ).pipe(Layer.provide(AI.EphemeralWorkspaces));
 * ```
 *
 * @layer
 * @provides AI.Sandboxes
 * @peer @alchemy.run/e2b
 */
export const Sandboxes = <E, R>(
  base: Effect.Effect<E2B.SandboxBase, E, R>,
  options: SandboxesOptions = {},
) => {
  const timeout = options.timeout ?? 600;
  return Layer.effect(
    SandboxesService,
    Effect.gen(function* () {
      const template = yield* base;
      // What a sandbox starts from is what its workspaces mount on.
      const workspaces = yield* mountWorkspaces(USE, template);
      const sandboxes = yield* E2B.CreateSandbox(template);
      // The volume a workspaces Layer mounts goes on every sandbox created.
      const mounts = workspaces.mounts?.entries as
        | ReadonlyArray<E2B.VolumeMount | E2B.BoundVolumeMount>
        | undefined;
      const create = (key: string) => sandboxes.create({ metadata: { key }, timeout, mounts });
      const find = (key: string) =>
        sandboxes.list({ metadata: { key }, state: ["running", "paused"] });

      return {
        open: Effect.fn(function* (key) {
          const [existing] = yield* find(key);
          const sandbox = existing
            ? yield* sandboxes.connect(existing.sandboxID, { timeout })
            : yield* create(key);
          return yield* openWorkspace(workspaces, key, sandbox);
        }),
        suspend: Effect.fn(function* (key) {
          const [existing] = yield* find(key);
          if (existing?.state !== "running") return;
          const sandbox = yield* sandboxes.connect(existing.sandboxID);
          yield* sandbox.pause();
        }),
        remove: Effect.fn(function* (key) {
          const found = yield* find(key);
          // A workspace that outlives its sandbox is emptied from one: the
          // sandbox found, or a new one when E2B has already killed it.
          const made =
            found[0] === undefined && workspaces.lasting ? yield* create(key) : undefined;
          if (found[0] !== undefined) {
            yield* removeWorkspace(workspaces, key, sandboxes.connect(found[0].sandboxID));
          } else if (made !== undefined) {
            yield* removeWorkspace(workspaces, key, Effect.succeed(made));
            yield* sandboxes.kill(made.sandboxId);
          }
          yield* Effect.forEach(found, (sandbox) => sandboxes.kill(sandbox.sandboxID));
        }),
      };
    }),
  ).pipe(Layer.provide(E2B.CreateSandboxHttp));
};
