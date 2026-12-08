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
      const sandboxes = yield* Daytona.CreateSandbox(yield* base);

      /** The sandbox `getOrCreate` named `key`, if any. */
      const find = (key: string) =>
        sandboxes
          .search({ labels: { name: key } })
          .pipe(Effect.map((page) => page.sandboxes.find((s) => s.status !== "deleted")));

      return {
        open: (key) =>
          sandboxes.getOrCreate(key, {
            persistent: true,
            lifecyclePolicy: {
              idleExpiry: options.idleTimeout ?? "15 minutes",
              onIdleTimeout: "stop",
              timeout: options.timeout ?? "8 hours",
              onTimeout: "stop",
            },
          }),
        suspend: Effect.fn(function* (key) {
          const found = yield* find(key);
          if (found === undefined || found.status !== "running") return;
          const sandbox = yield* sandboxes.get(found.id);
          if (sandbox !== undefined) yield* sandbox.stopSandbox();
        }),
        remove: Effect.fn(function* (key) {
          const found = yield* find(key);
          if (found !== undefined) yield* sandboxes.delete(found.id);
        }),
      };
    }),
  ).pipe(Layer.provide(Daytona.CreateSandboxHttp));
