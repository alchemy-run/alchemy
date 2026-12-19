/**
 * `AI.Sandboxes` on Modal.
 *
 * @module
 */
import * as Modal from "@alchemy.run/modal";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { mountWorkspaces, openWorkspace, removeWorkspace } from "../internal/workspaces.ts";
import { Sandboxes as SandboxesService } from "../Sandbox.ts";

const USE = { platform: "AIModal.Sandboxes" };

/** Options of {@link Sandboxes}. */
export interface SandboxesOptions {
  /**
   * How long a sandbox may be idle before Modal ends it.
   * @default "10 minutes"
   */
  readonly idleTimeout?: NonNullable<Parameters<Modal.SandboxesClient["create"]>[0]>["idleTimeout"];
}

/**
 * Run a harness's sandboxes on Modal, each started from `base`. A sandbox
 * is named by its key. Modal has no pause, so `suspend` does nothing unless
 * the files are kept elsewhere: Modal ends an idle sandbox, and the next
 * `open` creates an empty one. Provide `AIModal.VolumeWorkspaces` and
 * `suspend` ends the sandbox, whose files the next one finds.
 *
 * **Example:** Sandboxes from an image
 * ```typescript
 * import * as AI from "@alchemy.run/ai";
 * import * as AIModal from "@alchemy.run/ai/Modal";
 * import * as Modal from "@alchemy.run/modal";
 * import * as Effect from "effect/Effect";
 * import * as Layer from "effect/Layer";
 *
 * export const Sandboxes = AIModal.Sandboxes(
 *   Effect.gen(function* () {
 *     const app = yield* Modal.App("App", {});
 *     return yield* Modal.Image("Base", { app, image: "node:22-bookworm" });
 *   }),
 * ).pipe(Layer.provide(AI.EphemeralWorkspaces));
 * ```
 *
 * @layer
 * @provides AI.Sandboxes
 * @peer @alchemy.run/modal
 */
export const Sandboxes = <E, R>(
  base: Effect.Effect<Modal.Image, E, R>,
  options: SandboxesOptions = {},
) =>
  Layer.effect(
    SandboxesService,
    Effect.gen(function* () {
      const image = yield* base;
      // What a sandbox starts from is what its workspaces mount on.
      const workspaces = yield* mountWorkspaces(USE, image);
      const sandboxes = yield* Modal.CreateSandbox(image);

      // Modal mounts a volume only as it creates a sandbox.
      const mounts = workspaces.mounts?.entries as ReadonlyArray<Modal.SandboxMount> | undefined;
      const create = (key: string) =>
        sandboxes.create({
          name: key,
          mounts,
          idleTimeout: options.idleTimeout ?? "10 minutes",
        });

      // A sandbox keeps its name, and `fromName` finds it, until it has
      // ended: wait, so the next `open` makes a new one.
      const end = (sandbox: Modal.SandboxHandle) =>
        Effect.andThen(sandbox.terminate(), sandbox.wait("1 minute"));

      return {
        open: Effect.fn(function* (key) {
          const sandbox = (yield* sandboxes.fromName(key)) ?? (yield* create(key));
          return yield* openWorkspace(workspaces, key, sandbox);
        }),
        // Modal has no pause. A sandbox whose files are kept elsewhere is
        // ended, and the next one finds them; any other is left to idle out.
        suspend: Effect.fn(function* (key) {
          if (!workspaces.lasting) return;
          const sandbox = yield* sandboxes.fromName(key);
          if (sandbox !== undefined) yield* end(sandbox);
        }),
        remove: Effect.fn(function* (key) {
          const running = yield* sandboxes.fromName(key);
          // The workspace outlives the sandbox, so a sandbox that has
          // already ended is made again to empty it.
          const sandbox = running ?? (workspaces.lasting ? yield* create(key) : undefined);
          if (sandbox === undefined) return;
          yield* removeWorkspace(workspaces, key, Effect.succeed(sandbox));
          yield* end(sandbox);
        }),
      };
    }),
  ).pipe(Layer.provide(Modal.CreateSandboxHttp));
