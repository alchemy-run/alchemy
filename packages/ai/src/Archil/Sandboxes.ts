/**
 * `AI.Sandboxes` on Archil.
 *
 * @module
 */
import * as Archil from "@alchemy.run/archil";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { mountWorkspaces, openWorkspace, removeWorkspace } from "../internal/workspaces.ts";
import { Sandboxes as SandboxesService } from "../Sandbox.ts";

const USE = { platform: "AIArchil.Sandboxes" };

/**
 * Run a harness's sandboxes on Archil, each started from `base`. A sandbox
 * is named by its key. `suspend` pauses a running sandbox, keeping its
 * memory and files; Archil also pauses an idle one, and resumes it on the
 * next command. Provide `AIArchil.DiskWorkspaces` and a sandbox's files
 * outlive it, on a disk every sandbox is created with.
 *
 * **Example:** Sandboxes from an image
 * ```typescript
 * import * as AI from "@alchemy.run/ai";
 * import * as AIArchil from "@alchemy.run/ai/Archil";
 * import * as Archil from "@alchemy.run/archil";
 *
 * import * as Layer from "effect/Layer";
 *
 * export const Sandbox = AIArchil.Sandboxes(
 *   Archil.Image("Base", { image: "node:22-bookworm" }),
 * ).pipe(Layer.provide(AI.EphemeralWorkspaces));
 * ```
 *
 * @layer
 * @provides AI.Sandboxes
 * @peer @alchemy.run/archil
 */
export const Sandboxes = <E, R>(base: Effect.Effect<Archil.Image, E, R>) =>
  Layer.effect(
    SandboxesService,
    Effect.gen(function* () {
      const image = yield* base;
      // What a sandbox starts from is what its workspaces mount on.
      const workspaces = yield* mountWorkspaces(USE, image);
      const sandboxes = yield* Archil.CreateSandbox(image);

      // Archil mounts a disk only as it creates a sandbox.
      const mounts = workspaces.mounts?.entries as Array<Archil.DiskMount> | undefined;
      const create = (key: string) => sandboxes.create({ name: key, mounts });

      return {
        open: (key) =>
          Effect.flatMap(create(key), (sandbox) => openWorkspace(workspaces, key, sandbox)),
        suspend: Effect.fn(function* (key) {
          const sandbox = yield* sandboxes.get(key);
          if (sandbox === undefined) return;
          const { status } = yield* sandbox.refresh();
          if (status === "running") yield* sandbox.pause();
        }),
        remove: (key) =>
          removeWorkspace(workspaces, key, create(key)).pipe(Effect.andThen(sandboxes.delete(key))),
      };
    }),
  ).pipe(Layer.provide(Archil.CreateSandboxHttp));
