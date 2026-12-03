import type { Storage as PiStorage } from "@earendil-works/pi-durable";
import { Callbacks } from "alchemy/Callback";
import { ObjectState } from "alchemy/Workers/ObjectHost";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { PiError } from "./Errors.ts";
import { ObjectLogStorage } from "./internal/object.ts";
import { fromPi } from "./internal/promise.ts";

/** One instance's storage, opened on first use. */
export interface InstanceStorage {
  /**
   * Identifies this instance among every instance of the harness: a Durable
   * Object's id, a file's path. Conversation ids are only unique within it.
   */
  readonly id: string;
  /** Open Pi's storage. Runs once per instance, on the first call. */
  readonly open: (prefix: string) => Effect.Effect<PiStorage, PiError>;
  /**
   * Whether the process can be evicted while work is pending (a Durable
   * Object). The harness then keeps a durable alarm armed and resumes from
   * it; a long-lived process resumes once, when it opens.
   */
  readonly evictable: boolean;
  /**
   * The durable callbacks of an evictable instance: what the harness
   * registers its wake-up with.
   */
  readonly callbacks?: Layer.Layer<Callbacks>;
  /**
   * Small values kept beside the sessions (who each acts as). Without it
   * they are kept for the life of the instance.
   */
  readonly values?: {
    readonly get: (key: string) => Effect.Effect<string | undefined>;
    readonly put: (key: string, value: string) => Effect.Effect<void>;
  };
}

/**
 * Where a harness keeps its conversations. Pi Durable allows one owner per
 * storage, so each host provides the storage only it owns: a Durable
 * Object's SQLite, a file on a volume.
 */
export class Storage extends Context.Service<
  Storage,
  {
    /**
     * The storage of the instance yielding the harness. Runs where the
     * harness is yielded (a Durable Object's outer Effect, once per
     * instance); its only I/O is on the instance's own storage.
     */
    readonly instance: Effect.Effect<InstanceStorage>;
  }
>()("Pi.Storage") {}

/** Memory instances opened by this process: each is its own instance. */
let memoryInstances = 0;

/**
 * Keep conversations in memory: gone when the process ends. For tests.
 *
 * @layer
 * @provides Pi.Storage
 */
export const MemoryStorage: Layer.Layer<Storage> = Layer.succeed(Storage, {
  instance: Effect.sync(() => ({
    id: `memory:${++memoryInstances}`,
    evictable: false,
    open: () =>
      fromPi(async () => {
        const { MemoryStorage } = await import("@earendil-works/pi-durable/storage/memory");
        return new MemoryStorage();
      }),
  })),
});

/**
 * Keep conversations in a SQLite file, for a long-lived process that owns
 * it alone: a Fly Machine with a volume, an ECS task on EFS, a container.
 * Needs Node or Bun.
 *
 * @layer
 * @provides Pi.Storage
 */
export const SqliteFile = (path: string): Layer.Layer<Storage> =>
  Layer.succeed(Storage, {
    instance: Effect.sync((): InstanceStorage => ({
      id: path,
      evictable: false,
      open: (prefix) =>
        fromPi(async () => {
          const { openNodeSqliteStorage } =
            await import("@earendil-works/pi-durable/storage/sqlite/node");
          return openNodeSqliteStorage(path, { prefix });
        }),
    })),
  });

/** Where an object keeps the id its harness's sandboxes are keyed on. */
const INSTANCE_ID = "pi:instance";

/**
 * Keep a harness's conversations in the storage of the object that yields
 * it: on `AICluster.ProcessSessions`, the rows an Effect Cluster entity has
 * in the cluster's Postgres. The conversations follow the entity to
 * whichever runner holds its shard, and the harness keeps the entity's
 * alarm armed while Pi has work, so a session whose runner stops carries on
 * where it stopped.
 *
 * Every commit is kept under the harness's prefix (`pi_` by default) and
 * replayed into memory when the object starts; nothing compacts them yet,
 * so a long-lived session takes longer to start as it grows. On a
 * Cloudflare Durable Object, use `PiCloudflare.DurableObjectStorage`, which
 * keeps them in the object's SQLite.
 *
 * **Example:** A process's sessions on Effect Cluster
 * ```typescript
 * const Harness = Layer.mergeAll(Pi.HarnessLive, AI.DefaultModel(Smart)).pipe(
 *   Layer.provide(Layer.mergeAll(Pi.ObjectStorage, SmartLive)),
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
export const ObjectStorage: Layer.Layer<Storage> = Layer.succeed(Storage, {
  instance: Effect.gen(function* () {
    const state = yield* Effect.serviceOption(ObjectState);
    if (Option.isNone(state)) {
      // At plan time, and anywhere outside an object: nothing opens the storage.
      return {
        id: "",
        evictable: false,
        open: () =>
          Effect.fail(
            new PiError({ message: "Pi.ObjectStorage is only available inside an object" }),
          ),
      } satisfies InstanceStorage;
    }
    const storage = state.value.storage;
    // The object's own id, kept with it, so its sandboxes are found again wherever it runs.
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
      },
      open: (prefix) => fromPi(() => ObjectLogStorage.open(storage, prefix)),
    } satisfies InstanceStorage;
  }),
});
