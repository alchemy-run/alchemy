/**
 * Pi Durable on Cloudflare: conversations in a Durable Object's SQLite.
 *
 * @module
 */
import {
  DurableObjectCallbacks,
  outsideAlarmPass,
} from "@alchemy.run/cloudflare/Workers/AlarmCallback";
import { DurableObjectState } from "@alchemy.run/cloudflare/Workers/DurableObjectState";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { PiError } from "../Errors.ts";
import { fromPi } from "../internal/promise.ts";
import { removeFromSqlite, type SqlDatabase } from "../internal/remove.ts";
import { Storage, type InstanceStorage } from "../Storage.ts";

/**
 * Keep a harness's conversations in the SQLite of the Durable Object that
 * yields it, under the harness's table prefix (`pi_` by default). The
 * harness keeps the object's alarm armed while Pi has work, so an evicted
 * object wakes up and resumes where it stopped.
 *
 * **Example:** A harness in a Durable Object
 * ```typescript
 * const HarnessLive = Layer.mergeAll(ModelsLive, PiCloudflare.DurableObjectStorage);
 * ```
 *
 * @layer
 * @provides Pi.Storage
 */
export const DurableObjectStorage: Layer.Layer<Storage> = Layer.succeed(Storage, {
  instance: DurableObjectState.pipe(
    Effect.serviceOption,
    Effect.map((state) => ({
      // At plan time the state is a stand-in with no id, and nothing opens the storage.
      id: Option.match(state, { onNone: () => "", onSome: (state) => state.id?.toString() ?? "" }),
      evictable: true,
      detached: outsideAlarmPass,
      ...(Option.isSome(state)
        ? {
            callbacks: DurableObjectCallbacks.pipe(
              Layer.provide(Layer.succeed(DurableObjectState, state.value)),
            ),
            values: {
              // The object's own key-value storage, beside the harness's tables.
              get: (key: string) =>
                Effect.promise(() =>
                  (
                    state.value.raw as unknown as {
                      storage: {
                        get(key: string): Promise<string | undefined>;
                      };
                    }
                  ).storage.get(`alchemy:${key}`),
                ),
              put: (key: string, value: string) =>
                Effect.promise(() =>
                  (
                    state.value.raw as unknown as {
                      storage: {
                        put(key: string, value: string): Promise<void>;
                      };
                    }
                  ).storage.put(`alchemy:${key}`, value),
                ),
              delete: (key: string) =>
                Effect.promise(() =>
                  (
                    state.value.raw as unknown as {
                      storage: {
                        delete(key: string): Promise<boolean>;
                      };
                    }
                  ).storage.delete(`alchemy:${key}`),
                ).pipe(Effect.asVoid),
            },
          }
        : {}),
      ...opening(state),
    })),
  ),
});

/** Opening the object's SQLite for Pi, and removing a conversation from the tables Pi keeps in it. */
const opening = (
  state: Option.Option<DurableObjectState["Service"]>,
): Pick<InstanceStorage, "open" | "remove"> => {
  let opened: { readonly database: SqlDatabase; readonly prefix: string } | undefined;
  return {
    open: (prefix) =>
      Option.isNone(state)
        ? Effect.fail(
            new PiError({
              message:
                "PiCloudflare.DurableObjectStorage is only available inside a Durable Object",
            }),
          )
        : fromPi(async () => {
            const [{ DurableObjectSqliteDatabase }, { SqliteStorage }] = await Promise.all([
              import("@earendil-works/pi-durable/storage/sqlite/cloudflare"),
              import("@earendil-works/pi-durable/storage/sqlite"),
            ]);
            // The database is kept: a removal runs on it, in line with Pi's own writes.
            const database = new DurableObjectSqliteDatabase(
              (state.value.raw as unknown as { storage: never }).storage,
            );
            opened = { database, prefix };
            return SqliteStorage.open(database, { prefix });
          }),
    remove: (conversationId) =>
      Effect.suspend(() =>
        opened === undefined
          ? Effect.fail(
              new PiError({ message: "The storage is not open: nothing is stored in it yet." }),
            )
          : removeFromSqlite(opened.database, opened.prefix, conversationId),
      ),
  };
};
