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

/** The states a sandbox rests in. Daytona refuses a start, stop or delete in any other. */
const RESTING: ReadonlyArray<string | undefined> = [
  "started",
  "stopped",
  "archived",
  "paused",
  "error",
  "destroyed",
];

/** Wait for a start or stop that is under way to land, and return the state it lands in. */
const settled = (sandbox: Daytona.DaytonaSandbox) =>
  sandbox.getSandbox().pipe(
    Effect.repeat({
      schedule: Schedule.spaced("1 second"),
      until: ({ state }) => RESTING.includes(state),
      times: 120,
    }),
    Effect.map(({ state }) => state),
  );

/** Start a sandbox that is not running, once whatever it was doing is done. */
const started = Effect.fn(function* (sandbox: Daytona.DaytonaSandbox) {
  if ((yield* settled(sandbox)) === "started") return sandbox;
  yield* sandbox.startSandbox();
  yield* settled(sandbox);
  return sandbox;
});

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

      /** The key's sandbox, running: the one there is, or a new one. */
      const running = (key: string) =>
        Effect.gen(function* () {
          const existing = yield* sandboxes.get(key);
          return existing === undefined ? yield* create(key) : yield* started(existing);
        }).pipe(
          // A removed sandbox keeps its name until Daytona has destroyed it,
          // and another caller may have just created it: look again.
          Effect.retry({
            while: (error) => error._tag === "SandboxAlreadyExists",
            schedule: Schedule.spaced("1 second"),
            times: 60,
          }),
        );

      return {
        open: (key) =>
          Effect.flatMap(running(key), (sandbox) => openWorkspace(workspaces, key, sandbox)),
        suspend: Effect.fn(function* (key) {
          const existing = yield* sandboxes.get(key);
          if (existing === undefined) return;
          if ((yield* settled(existing)) !== "started") return;
          yield* existing.stopSandbox();
          // The next `open` starts it, which Daytona refuses until it has stopped.
          yield* settled(existing);
        }),
        remove: Effect.fn(function* (key) {
          if (workspaces.lasting) {
            // The workspace outlives the sandbox, so a sandbox Daytona has
            // already deleted is made again to empty it.
            const sandbox = yield* running(key);
            yield* removeWorkspace(workspaces, key, Effect.succeed(sandbox));
            // By id: the name may still belong to a sandbox Daytona is destroying.
            return yield* sandboxes.delete(sandbox.sandboxId);
          }
          const existing = yield* sandboxes.get(key);
          if (existing === undefined) return;
          yield* settled(existing);
          yield* sandboxes.delete(existing.sandboxId);
        }),
      };
    }),
  ).pipe(Layer.provide(Daytona.CreateSandboxHttp));
