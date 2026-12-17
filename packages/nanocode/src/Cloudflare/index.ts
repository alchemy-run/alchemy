import { DurableObjectState } from "@alchemy.run/cloudflare/Workers/DurableObjectState";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { Contracts } from "nanocode-ts";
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
 * @layer
 * @provides Nanocode.Storage
 */
export const DurableObjectStorage = (
  module: ReturnType<Storage["Service"]["module"]> = async () =>
    (await import("nanocode-ts/nanocode_wasm_claude.wasm")).default,
) =>
  Layer.effect(
    Storage,
    Effect.gen(function* () {
      const { raw } = yield* DurableObjectState;
      const state = raw as unknown as {
        waitUntil(work: Promise<void>): void;
        storage: {
          sql: {
            exec(
              query: string,
              ...values: Contracts.SqlValue[]
            ): { raw(): Iterable<Contracts.SqlValue[]> };
          };
          transactionSync<A>(run: () => A): A;
        };
      };
      const { storage } = state;
      const sql: Contracts.SqlHost = {
        dialect: "sqlite",
        sole_writer: true,
        sync_reads: true,
        value_limit: 2_097_152,
        transaction(_kind, _op, statements, access) {
          const run = () =>
            statements.map(([query, ...args]) =>
              Array.from(storage.sql.exec(query, ...args).raw()),
            );
          return access === "read" ? run() : storage.transactionSync(run);
        },
      };
      return {
        module: () => module,
        sql,
        waitUntil: (work: Promise<void>) => state.waitUntil(work),
      };
    }),
  );
