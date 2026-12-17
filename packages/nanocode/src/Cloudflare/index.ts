import { DurableObjectCallbacks } from "@alchemy.run/cloudflare/Workers/AlarmCallback";
import { DurableObjectState } from "@alchemy.run/cloudflare/Workers/DurableObjectState";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { Sql } from "nanocode-ts/cloudflare";
import { Storage } from "../Runtime.ts";

/**
 * Store Nanocode sessions in the SQLite database of the current Durable Object.
 * Import a compiled module so the Worker never has to compile WebAssembly.
 *
 * **Example:** Use the Claude build with AI.Process
 * ```ts
 * import { DurableObjectStorage } from "@alchemy.run/nanocode/Cloudflare";
 * const StorageLive = DurableObjectStorage();
 * ```
 *
 * Supply an observer as the second argument to measure SQLite statements, rows and duration.
 *
 * @layer
 * @provides Nanocode.Storage
 */
export const DurableObjectStorage = (
  module: ReturnType<Storage["Service"]["module"]> = async () =>
    (await import("nanocode-ts/nanocode_wasm_claude.wasm")).default,
  observe?: (sample: Sql.Observation) => void,
) =>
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
export { Split, type SplitProps } from "./Split.ts";
