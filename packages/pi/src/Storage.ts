import type { Storage as PiStorage } from "@earendil-works/pi-durable";
import type { MemoryStorage as PiMemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import type { Callbacks } from "alchemy/Callback";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { PiError } from "./Errors.ts";
import { isBun, openBunSqliteDatabase } from "./internal/bunSqlite.ts";
import { fromPi } from "./internal/promise.ts";
import { removeFromMemory, removeFromSqlite, type SqlDatabase } from "./internal/remove.ts";

/** A storage is asked to remove a conversation only after the harness opened it. */
const notOpen = new PiError({ message: "The storage is not open: nothing is stored in it yet." });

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
   * Remove everything stored for one conversation, by its id: its entries,
   * tasks, submissions and documents, and the conversations its tasks own.
   * Pi's own storage only appends, so the storage beneath it removes them.
   *
   * The harness calls it once the conversation is stopped and has nothing
   * left to write. It fails for a conversation another was forked from.
   */
  readonly remove: (conversationId: number) => Effect.Effect<void, PiError>;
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
   * Run an Effect apart from the callback invocation it is in. The harness
   * may be opened by its wake-up, and what it runs outlives that invocation,
   * which refuses schedules once it is over.
   */
  readonly detached?: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
  /**
   * Small values kept beside the sessions (who each acts as). Without it
   * they are kept for the life of the instance.
   */
  readonly values?: {
    readonly get: (key: string) => Effect.Effect<string | undefined>;
    readonly put: (key: string, value: string) => Effect.Effect<void>;
    /** Remove a value. Does nothing when there is none. */
    readonly delete: (key: string) => Effect.Effect<void>;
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
  instance: Effect.sync((): InstanceStorage => {
    let opened: PiMemoryStorage | undefined;
    return {
      id: `memory:${++memoryInstances}`,
      evictable: false,
      open: () =>
        fromPi(async () => {
          const { MemoryStorage } = await import("@earendil-works/pi-durable/storage/memory");
          return (opened = new MemoryStorage());
        }),
      remove: (conversationId) =>
        Effect.suspend(() =>
          opened === undefined ? Effect.fail(notOpen) : removeFromMemory(opened, conversationId),
        ),
    };
  }),
});

/**
 * Keep conversations in a SQLite file, for a long-lived process that owns
 * it alone: a Fly Machine with a volume, an ECS task on EFS, a container.
 * It opens the file with the SQLite built into the runtime it runs on:
 * `bun:sqlite` on Bun, `node:sqlite` on Node.js 22.5 or later.
 *
 * @layer
 * @provides Pi.Storage
 */
export const SqliteFileStorage = (path: string): Layer.Layer<Storage> =>
  Layer.succeed(Storage, {
    instance: Effect.sync((): InstanceStorage => {
      let opened: { readonly database: SqlDatabase; readonly prefix: string } | undefined;
      return {
        id: path,
        evictable: false,
        open: (prefix) =>
          fromPi(async () => {
            const { SqliteStorage } = await import("@earendil-works/pi-durable/storage/sqlite");
            // Bun opens the file with `bun:sqlite`; Node with `node:sqlite`, which Bun lacks.
            // The connection is kept: a removal runs on it, in line with Pi's own writes.
            const database = isBun()
              ? await openBunSqliteDatabase(path)
              : await (
                  await import("@earendil-works/pi-durable/storage/sqlite/node")
                ).openNodeSqliteDatabase(path);
            opened = { database, prefix };
            return SqliteStorage.open(database, { prefix });
          }),
        remove: (conversationId) =>
          Effect.suspend(() =>
            opened === undefined
              ? Effect.fail(notOpen)
              : removeFromSqlite(opened.database, opened.prefix, conversationId),
          ),
      };
    }),
  });
