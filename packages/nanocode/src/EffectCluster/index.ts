import { InstanceDatabase } from "@alchemy.run/effect-cluster/Host";
import { Callbacks } from "alchemy/Callback";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { entityStorage } from "#entity-storage";
import { Storage } from "../Runtime.ts";

/**
 * Store a harness in the Effect Cluster entity's Durable Object or in shared
 * PostgreSQL tables keyed by the entity on the runner's connection. Use with AICluster.EntitySessions.
 *
 * @layer
 * @provides Nanocode.Storage
 * @peer @alchemy.run/effect-cluster
 * @peer postgres
 */
export const EntityStorage: Layer.Layer<Storage> = Layer.effect(
  Storage,
  Effect.gen(function* () {
    const database = yield* Effect.serviceOption(InstanceDatabase);
    const callbacks = yield* Effect.serviceOption(Callbacks);
    if (database._tag === "None") {
      const error = new Error("Nanocode.EntityStorage requires an Effect Cluster entity");
      return {
        module: () => {
          throw error;
        },
        sql: Effect.die(error),
      };
    }
    const db = database.value;
    const storage = yield* Effect.promise(() => entityStorage(db));
    return {
      ...storage,
      callbacks: callbacks._tag === "Some" ? Layer.succeed(Callbacks, callbacks.value) : undefined,
    };
  }),
);
