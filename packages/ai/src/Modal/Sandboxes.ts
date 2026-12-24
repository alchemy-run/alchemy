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
 * `open` creates an empty one. Provide `AIModal.VolumeWorkspaces`,
 * `AIModal.BucketWorkspaces` or `AIModal.SnapshotWorkspaces` and `suspend`
 * ends the sandbox, whose files the next one finds.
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
      // Snapshot workspaces keep a sandbox's disk as an image of the App.
      const images = workspaces.native === undefined ? undefined : yield* Modal.CreateImage(image);
      const appId = sandboxes.appId;
      // The tag a sandbox's snapshot is published under, in the App's environment.
      const tagOf = (key: string) => Effect.map(appId, (app) => `${app}-${key}`);

      // Modal mounts a volume or a bucket only as it creates a sandbox.
      const mounts = workspaces.mounts?.entries as ReadonlyArray<Modal.SandboxMount> | undefined;
      const create = Effect.fn(function* (key: string) {
        const snapshot =
          images === undefined ? undefined : yield* images.fromTag(yield* tagOf(key));
        return yield* sandboxes.create({
          name: key,
          image: snapshot,
          mounts,
          idleTimeout: options.idleTimeout ?? "10 minutes",
        });
      });

      // A sandbox keeps its name, and `fromName` finds it, until it has
      // ended: wait, so the next `open` makes a new one.
      const end = (sandbox: Modal.SandboxHandle) =>
        Effect.andThen(sandbox.terminate(), sandbox.wait("1 minute"));

      // Save the sandbox's disk under its key's tag. The snapshot it
      // replaces is deleted once the tag has moved.
      const save = Effect.fn(function* (
        client: Modal.ImagesClient,
        key: string,
        sandbox: Modal.SandboxHandle,
      ) {
        const tag = yield* tagOf(key);
        const previous = yield* client.fromTag(tag);
        const snapshot = yield* sandbox.snapshotFilesystem("5 minutes");
        yield* client.publish(snapshot, tag);
        if (previous !== undefined && previous.imageId !== snapshot.imageId) {
          yield* client.delete(previous);
        }
      });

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
          if (sandbox === undefined) return;
          if (images !== undefined) yield* save(images, key, sandbox);
          yield* end(sandbox);
        }),
        remove: Effect.fn(function* (key) {
          const running = yield* sandboxes.fromName(key);
          if (images !== undefined) {
            if (running !== undefined) yield* end(running);
            const tag = yield* tagOf(key);
            const snapshot = yield* images.fromTag(tag);
            if (snapshot === undefined) return;
            yield* images.unpublish(tag);
            yield* images.delete(snapshot);
            return;
          }
          // The workspace outlives the sandbox, so a sandbox that has
          // already ended is made again to empty it.
          const sandbox = running ?? (workspaces.lasting ? yield* create(key) : undefined);
          if (sandbox === undefined) return;
          yield* removeWorkspace(workspaces, key, Effect.succeed(sandbox));
          yield* end(sandbox);
        }),
      };
    }),
  ).pipe(Layer.provide(Layer.mergeAll(Modal.CreateSandboxHttp, Modal.CreateImageHttp)));
