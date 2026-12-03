/**
 * Pi Durable on Effect Cluster: conversations in the database behind an
 * entity's storage.
 *
 * @module
 */
import { InstanceDatabase } from "@alchemy.run/effect-cluster/Host";
import { Callbacks } from "alchemy/Callback";
import { ObjectState } from "alchemy/Workers/ObjectHost";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { PiError } from "../Errors.ts";
import { PostgresStorage } from "../internal/postgres.ts";
import { fromPi } from "../internal/promise.ts";
import { removeFromSqlite } from "../internal/remove.ts";
import { type InstanceStorage, Storage } from "../Storage.ts";

/** Where an entity keeps the id its harness's sandboxes are keyed on. */
const INSTANCE_ID = "pi:instance";

const notInEntity = new PiError({
  message: "PiCluster.EntityStorage is only available inside an Effect Cluster entity",
});

/** A conversation is removed only from a storage the harness opened. */
const notOpen = new PiError({ message: "The storage is not open: nothing is stored in it yet." });

const outside: InstanceStorage = {
  id: "",
  evictable: false,
  open: () => Effect.fail(notInEntity),
  remove: () => Effect.fail(notInEntity),
};

/**
 * Keep a harness's conversations in the database behind the Effect Cluster
 * entity that yields it (`AICluster.ProcessSessions`): Pi's tables in the
 * Durable Object's SQLite on `ClusterCloudflare.DurableObjectPool`, and in
 * the cluster's Postgres on every other pool, beside the entity's rows. The
 * conversations follow the entity to whichever runner holds its shard, and
 * the harness keeps the entity's alarm armed while Pi has work, so a session
 * whose runner stops carries on where it stopped.
 *
 * **Example:** A process's sessions on Effect Cluster
 * ```typescript
 * const Harness = Layer.mergeAll(Pi.HarnessLive, AI.DefaultModel(Smart)).pipe(
 *   Layer.provide(Layer.mergeAll(PiCluster.EntityStorage, SmartLive)),
 * );
 *
 * export default AICluster.ProcessSessions(
 *   "Sessions",
 *   { main: import.meta.url, pool: Default },
 *   EngineerLive.pipe(Layer.provide(Harness)),
 * );
 * ```
 *
 * @layer
 * @provides Pi.Storage
 */
export const EntityStorage: Layer.Layer<Storage> = Layer.succeed(Storage, {
  instance: Effect.gen(function* () {
    const state = yield* Effect.serviceOption(ObjectState);
    const database = yield* Effect.serviceOption(InstanceDatabase);
    // At plan time, and anywhere outside an entity: nothing opens the storage.
    if (Option.isNone(state) || Option.isNone(database)) return outside;
    const storage = state.value.storage;
    // The entity's own id, kept with it, so its sandboxes are found again wherever it runs.
    let id = yield* storage.get<string>(INSTANCE_ID);
    if (id === undefined) {
      id = yield* Effect.flatMap(SecureRandom.SecureRandom, (random) => random.uuidV4()).pipe(
        Effect.provide(SecureRandom.layerWebCrypto),
      );
      yield* storage.put(INSTANCE_ID, id);
    }
    const callbacks = yield* Effect.serviceOption(Callbacks);
    return {
      id,
      evictable: Option.isSome(callbacks),
      ...(Option.isSome(callbacks) ? { callbacks: Layer.succeed(Callbacks, callbacks.value) } : {}),
      values: {
        get: (key) => storage.get<string>(`alchemy:${key}`),
        put: (key, value) => storage.put(`alchemy:${key}`, value),
        delete: (key) => Effect.asVoid(storage.delete(`alchemy:${key}`)),
      },
      ...opening(database.value),
    } satisfies InstanceStorage;
  }),
});

/**
 * Opening Pi's tables in the entity's database, and removing a conversation
 * from them: in the Durable Object's SQLite, or the entity's rows of the
 * cluster's Postgres.
 */
const opening = (
  database: InstanceDatabase["Service"],
): Pick<InstanceStorage, "open" | "remove"> => {
  let remove: ((conversationId: number) => Effect.Effect<void, PiError>) | undefined;
  return {
    open: (prefix) =>
      fromPi(async () => {
        if (database.kind === "postgres") {
          const storage = await PostgresStorage.open(database.sql, database.object, prefix);
          remove = (conversationId) => storage.remove(conversationId);
          return storage;
        }
        const [{ DurableObjectSqliteDatabase }, { SqliteStorage }] = await Promise.all([
          import("@earendil-works/pi-durable/storage/sqlite/cloudflare"),
          import("@earendil-works/pi-durable/storage/sqlite"),
        ]);
        // The database is kept: a removal runs on it, in line with Pi's own writes.
        const sqlite = new DurableObjectSqliteDatabase(database.storage as never);
        remove = (conversationId) => removeFromSqlite(sqlite, prefix, conversationId);
        return SqliteStorage.open(sqlite, { prefix });
      }),
    remove: (conversationId) =>
      Effect.suspend(() => (remove === undefined ? Effect.fail(notOpen) : remove(conversationId))),
  };
};
