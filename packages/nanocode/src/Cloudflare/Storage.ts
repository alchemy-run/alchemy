import { DurableObjectCallbacks } from "@alchemy.run/cloudflare/Workers/AlarmCallback";
import { DurableObjectState } from "@alchemy.run/cloudflare/Workers/DurableObjectState";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { Sql } from "nanocode-ts/cloudflare";
import { Storage } from "../Runtime.ts";

/** Loads one compiled Nanocode module. */
export type Module = ReturnType<Storage["Service"]["module"]>;

/** Smaller build for direct Claude sessions without local Code Mode. */
export const claude = async () => (await import("nanocode-ts/nanocode_wasm_claude.wasm")).default;

/** Smaller build for direct Codex sessions without local Code Mode. */
export const codex = async () => (await import("nanocode-ts/nanocode_wasm_codex.wasm")).default;

/**
 * Store Nanocode sessions in the SQLite database of the current Durable Object,
 * running the module you pass. This file never references the full build, so a
 * Worker that imports it bundles only that module. Import from
 * `@alchemy.run/nanocode/Cloudflare` instead to default to the full build.
 *
 * ### Choosing a smaller build
 * **Example:** Run only the Claude build
 * ```ts
 * import { DurableObjectStorage, claude } from "@alchemy.run/nanocode/Cloudflare/Storage";
 * const StorageLive = DurableObjectStorage(claude);
 * ```
 *
 * Supply an observer as the second argument to measure SQLite statements, rows and duration.
 *
 * @layer
 * @provides Nanocode.Storage
 * @peer @alchemy.run/cloudflare
 */
export const DurableObjectStorage = (module: Module, observe?: (sample: Sql.Observation) => void) =>
  Layer.effect(
    Storage,
    Effect.gen(function* () {
      const instance = yield* Effect.serviceOption(DurableObjectState);
      if (instance._tag === "None")
        return {
          module: () => module,
          sql: Effect.die(new Error("Nanocode storage requires a Durable Object instance")),
        };
      const { raw } = instance.value;
      return {
        module: () => module,
        sql: Effect.promise(async () => {
          const { Sql } = await import("nanocode-ts/cloudflare");
          return Sql.create(raw.storage, {
            observe:
              observe &&
              ((sample) => {
                try {
                  observe(sample);
                } catch {
                  /* Observers must not fail a committed transaction. */
                }
              }),
          });
        }),
        callbacks: DurableObjectCallbacks.pipe(
          Layer.provide(Layer.succeed(DurableObjectState, instance.value)),
        ),
        waitUntil: (work: Promise<void>) => raw.waitUntil(work),
      };
    }),
  );
