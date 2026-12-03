/**
 * Pi Durable on Rivet: conversations in a Rivet Durable Object's SQLite.
 *
 * @module
 */
import { DurableObjectCallbacks } from "@alchemy.run/rivet/DurableObjectCallbacks";
import { DurableObjectState } from "@alchemy.run/rivet/DurableObjectState";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { PiError } from "../Errors.ts";
import { fromPi } from "../internal/promise.ts";
import { removeFromSqlite } from "../internal/remove.ts";
import { rivetSqliteDatabase } from "../internal/rivetSqlite.ts";
import { type InstanceStorage, Storage } from "../Storage.ts";

const notInObject = new PiError({
  message: "PiRivet.DurableObjectStorage is only available inside a Rivet Durable Object",
});

/** A conversation is removed only from a storage the harness opened. */
const notOpen = new PiError({ message: "The storage is not open: nothing is stored in it yet." });

/**
 * Keep a harness's conversations in the SQLite of the Rivet Durable Object
 * that yields it (one of `AIRivet.DurableObjectSessions`, or a
 * `Rivet.DurableObject` of your own), under the harness's table prefix
 * (`pi_` by default). The harness keeps the object's alarm armed while Pi
 * has work, so an object whose node stops wakes up on another and resumes
 * where it stopped.
 *
 * **Example:** A process's sessions on Rivet
 * ```typescript
 * const Harness = Layer.mergeAll(Pi.HarnessLive, AI.DefaultModel(Smart)).pipe(
 *   Layer.provide(Layer.mergeAll(PiRivet.DurableObjectStorage, SmartLive)),
 * );
 *
 * export default AIRivet.DurableObjectSessions(
 *   "Sessions",
 *   { main: import.meta.url, pool: Default },
 *   EngineerLive.pipe(Layer.provide(Harness)),
 * );
 * ```
 *
 * @layer
 * @provides Pi.Storage
 */
export const DurableObjectStorage: Layer.Layer<Storage> = Layer.succeed(Storage, {
  instance: Effect.map(Effect.serviceOption(DurableObjectState), (state): InstanceStorage => {
    // At plan time, and anywhere outside an object: nothing opens the storage.
    if (Option.isNone(state)) {
      return {
        id: "",
        evictable: false,
        open: () => Effect.fail(notInObject),
        remove: () => Effect.fail(notInObject),
      };
    }
    const storage = state.value.storage;
    const database = rivetSqliteDatabase(storage);
    let opened: string | undefined;
    return {
      id: state.value.id.toString(),
      evictable: true,
      callbacks: DurableObjectCallbacks.pipe(
        Layer.provide(Layer.succeed(DurableObjectState, state.value)),
      ),
      values: {
        // The object's own key-value storage, beside the harness's tables.
        get: (key) => storage.get<string>(`alchemy:${key}`),
        put: (key, value) => storage.put(`alchemy:${key}`, value),
        delete: (key) => Effect.asVoid(storage.delete(`alchemy:${key}`)),
      },
      open: (prefix) =>
        fromPi(async () => {
          const { SqliteStorage } = await import("@earendil-works/pi-durable/storage/sqlite");
          opened = prefix;
          return SqliteStorage.open(database, { prefix });
        }),
      remove: (conversationId) =>
        Effect.suspend(() =>
          opened === undefined
            ? Effect.fail(notOpen)
            : removeFromSqlite(database, opened, conversationId),
        ),
    };
  }),
});
