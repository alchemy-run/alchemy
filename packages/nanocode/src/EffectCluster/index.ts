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
 * Node.js runners load the SDK's WebAssembly file from disk, which their bundle
 * can't carry: install the pinned `nanocode-ts` in the runner image with the
 * `dockerfile` option, which `SwarmPool` (Docker) and `ServicePool` (Railway) take.
 * The other pools that run on Node.js have no such option, so they can't run it.
 * A `DurableObjectPool` needs nothing. PostgreSQL storage requires Node.js.
 *
 * ### Running on a pool of Node.js runners
 * **Example:** Install the SDK in the runner image
 * ```typescript
 * const pool = ClusterRailway.ServicePool("Notes", {
 *   dockerfile: ClusterRailway.RUNNER_DOCKERFILE.replace(
 *     "WORKDIR /app\n",
 *     "WORKDIR /app\nRUN npm install --ignore-scripts --omit=dev https://github.com/Plana-Solutions/nanocode-ts/releases/download/build-6c7052a/nanocode-ts-6c7052a.tgz\n",
 *   ),
 * }).pipe(Layer.provide(Database));
 * ```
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
