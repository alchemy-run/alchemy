import * as DurableObjects from "@alchemy.run/domain/DurableObjects";
import { RuntimeContext } from "alchemy/RuntimeContext";
import { type InputGateShape, makeInputGate } from "alchemy/Workers/InputGate";
import { instanceWorkLeases, WorkLeases } from "alchemy/Workers/ObjectHost";
import { storageCallbacks } from "alchemy/Workers/StorageCallbacks";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";

// ---------------------------------------------------------------- an in-process Durable Object host

/** Rows the objects of one host read from storage. */
export interface Stats {
  rowsRead: number;
  /** When set, counts what each put writes: the key's and the value's JSON length. */
  bytesWritten?: number;
  /** When set, counts the rows each put writes and each delete removes, as Durable Object billing does. */
  rowsWritten?: number;
}

/** Answers true for a key a put should fail to write, as a storage error would. */
export type FailPut = (key: string) => boolean;

/**
 * Asked after each commit (a transaction, or a write outside one) with the
 * object and what it stores now. Answering true stops the process there: the
 * commit stands, and the call that made it never continues.
 */
export type StopAfter = (object: string, data: ReadonlyMap<string, unknown>) => boolean;

/** Sorted key-value storage that counts the rows it reads, as Durable Object billing does. */
const makeStorage = (
  stats: Stats,
  data: Map<string, unknown>,
  failPut?: FailPut,
  stopAfter?: (data: ReadonlyMap<string, unknown>) => boolean,
): DurableObjects.ObjectStorage => {
  let transactions = 0;
  /** What was just written is committed, unless a transaction is still open. */
  const committed = Effect.suspend(() =>
    transactions === 0 && stopAfter?.(data) ? Effect.never : Effect.void,
  );
  const sortedKeys = () => [...data.keys()].sort();
  const clone = <T>(value: T): T => (value === undefined ? value : structuredClone(value));
  const write = (key: string, value: unknown) => {
    if (failPut?.(key)) throw new Error(`injected: writing ${key} failed`);
    if (stats.bytesWritten !== undefined) {
      stats.bytesWritten += key.length + (value === undefined ? 0 : JSON.stringify(value).length);
    }
    if (stats.rowsWritten !== undefined) stats.rowsWritten += 1;
    data.set(key, clone(value));
  };
  const storage: DurableObjects.ObjectStorage = {
    get: <T>(key: string) =>
      Effect.sync(() => {
        stats.rowsRead += 1;
        return clone(data.get(key) as T | undefined);
      }),
    put: ((keyOrEntries: string | Record<string, unknown>, value?: unknown) =>
      Effect.sync(() => {
        if (typeof keyOrEntries === "string") write(keyOrEntries, value);
        // Cloudflare's storage takes at most 128 keys a put.
        else if (Object.keys(keyOrEntries).length > 128) throw new Error("more than 128 keys");
        else for (const [key, entry] of Object.entries(keyOrEntries)) write(key, entry);
      }).pipe(Effect.tap(() => committed))) as DurableObjects.ObjectStorage["put"],
    delete: ((keyOrKeys: string | ReadonlyArray<string>) =>
      Effect.sync(() => {
        const remove = (key: string) => {
          const had = data.delete(key);
          if (had && stats.rowsWritten !== undefined) stats.rowsWritten += 1;
          return had;
        };
        if (typeof keyOrKeys === "string") return remove(keyOrKeys);
        // And at most 128 a delete.
        if (keyOrKeys.length > 128) throw new Error("more than 128 keys");
        return keyOrKeys.filter(remove).length;
      })) as DurableObjects.ObjectStorage["delete"],
    list: <T>(options: DurableObjects.ListOptions = {}) =>
      Effect.sync(() => {
        let keys = sortedKeys().filter(
          (key) =>
            (options.prefix === undefined || key.startsWith(options.prefix)) &&
            (options.start === undefined || key >= options.start) &&
            (options.startAfter === undefined || key > options.startAfter) &&
            (options.end === undefined || key < options.end),
        );
        if (options.reverse) keys.reverse();
        if (options.limit !== undefined) keys = keys.slice(0, options.limit);
        stats.rowsRead += keys.length;
        return new Map(keys.map((key) => [key, clone(data.get(key) as T)]));
      }),
    // Writes inside commit together: a failure restores what was there before.
    transaction: (effect) =>
      Effect.suspend(() => {
        const before = new Map(data);
        transactions += 1;
        return effect.pipe(
          Effect.onExit((exit) =>
            Effect.sync(() => {
              transactions -= 1;
              if (Exit.isSuccess(exit)) return;
              data.clear();
              for (const [key, value] of before) data.set(key, value);
            }),
          ),
          Effect.tap(() => committed),
        );
      }),
  };
  return storage;
};

/** What survives an object being evicted: its storage and its alarm. */
export interface Disk {
  readonly objects: Map<
    string,
    { readonly data: Map<string, unknown>; alarm: number | undefined; cls: string; name: string }
  >;
}

/** Wrap a call between objects: the test decides how long it takes, or whether it fails. */
export type Intercept = (
  call: { readonly cls: string; readonly method: string; readonly args: ReadonlyArray<unknown> },
  run: Effect.Effect<unknown, unknown>,
) => Effect.Effect<unknown, unknown>;

/**
 * Objects run in this process: one instance per name, built on its first
 * call, with storage that counts rows read and one alarm for its callbacks.
 * Calls cross a JSON boundary, as Workers RPC does.
 */
/**
 * Storage behind an instance's input gate, as Rivet's bridge runs it: each
 * operation waits for its call's turn, and a transaction holds the gate.
 */
const gatedStorage = (
  storage: DurableObjects.ObjectStorage,
  gate: InputGateShape,
): DurableObjects.ObjectStorage => ({
  get: (key) => gate.storage(storage.get(key)),
  put: ((keyOrEntries: string | Record<string, unknown>, value?: unknown) =>
    gate.storage(
      typeof keyOrEntries === "string"
        ? storage.put(keyOrEntries, value)
        : storage.put(keyOrEntries),
    )) as DurableObjects.ObjectStorage["put"],
  delete: ((keyOrKeys: string | ReadonlyArray<string>) =>
    typeof keyOrKeys === "string"
      ? gate.storage(storage.delete(keyOrKeys))
      : gate.storage(storage.delete(keyOrKeys))) as DurableObjects.ObjectStorage["delete"],
  list: (options) => gate.storage(storage.list(options)),
  transaction: (effect) => gate.exclusive(storage.transaction(effect)),
});

export const simHost = (
  stats: Stats,
  options: {
    readonly disk?: Disk;
    readonly intercept?: Intercept;
    /** Give each instance Rivet's input gate: construction and each call are calls of their own. */
    readonly inputGate?: boolean;
    /** Fail the puts it answers true for, inside or outside a transaction. */
    readonly failPut?: FailPut;
    /** Stop the process right after a commit it answers true for. */
    readonly stopAfter?: StopAfter;
    /**
     * Each instance's storage, in place of the one in memory: a host's own,
     * over a real database, behind the instance's input gate.
     */
    readonly storage?: (object: string, gate: InputGateShape) => DurableObjects.ObjectStorage;
  } = {},
) => {
  const disk = options.disk ?? { objects: new Map() };
  const classes = new Map<string, DurableObjects.ObjectImpl>();
  const instances = new Map<string, Effect.Effect<Record<string, unknown>>>();
  const scopes = new Map<string, Scope.Closeable>();
  const instance = (cls: string, name: string) => {
    const id = `${cls}/${name}`;
    let built = instances.get(id);
    if (built === undefined) {
      const saved = disk.objects.get(id) ?? { data: new Map(), alarm: undefined, cls, name };
      disk.objects.set(id, saved);
      const inputGate =
        options.inputGate || options.storage ? Effect.runSync(makeInputGate) : undefined;
      const asCall = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        inputGate === undefined ? effect : inputGate.call(effect);
      const { stopAfter } = options;
      const stored = makeStorage(
        stats,
        saved.data,
        options.failPut,
        stopAfter && ((data) => stopAfter(id, data)),
      );
      const storage =
        options.storage !== undefined
          ? options.storage(id, inputGate!)
          : inputGate === undefined
            ? stored
            : gatedStorage(stored, inputGate);
      const gate = Semaphore.makeUnsafe(1);
      const scope = Scope.makeUnsafe();
      scopes.set(id, scope);
      const services = Effect.gen(function* () {
        let timer: { readonly at: number; fiber?: Fiber.Fiber<void>; fired?: true } | undefined;
        // A host's own storage is set inside its transaction: the alarm is an
        // event of its own, as a host delivers it, and inherits none of that.
        const spawn = (effect: Effect.Effect<void>) =>
          options.storage === undefined
            ? Effect.forkIn(effect, scope)
            : Effect.tap(
                // Started after `timer` is set below: a fiber run here starts at once.
                Effect.sync(() => Effect.runFork(Effect.andThen(Effect.yieldNow, effect))),
                (forked) => Scope.addFinalizer(scope, Fiber.interrupt(forked)),
              );
        const set = Effect.fn(function* (at: number) {
          const previous = timer;
          const mine: { readonly at: number; fiber?: Fiber.Fiber<void>; fired?: true } = { at };
          timer = mine;
          saved.alarm = at;
          // Replacing an alarm cancels only a pending timer, never an alarm handler
          // that has already started running (which would drop a concurrent wakeup
          // that coalesced into `callbacks.fire` via `again = true`).
          if (previous?.fiber !== undefined && !previous.fired) {
            yield* Fiber.interrupt(previous.fiber);
          }
          if (timer !== mine) return;
          // Due at `at` on the instance's clock, also when a test moves that clock on.
          const due: Effect.Effect<void> = Effect.gen(function* () {
            const now = yield* Clock.currentTimeMillis;
            if (now < at) yield* Effect.andThen(Effect.sleep(Math.min(at - now, 50)), due);
          });
          // Like Cloudflare's, the alarm stays until its handler returns: an object
          // evicted while it runs gets it again.
          const fire = asCall(callbacks.fire).pipe(
            Effect.tap(() =>
              Effect.sync(() => {
                if (saved.alarm === at) saved.alarm = undefined;
              }),
            ),
          );
          const fiber = yield* spawn(
            due.pipe(
              Effect.andThen(
                Effect.uninterruptibleMask((restore) =>
                  Effect.suspend(() => {
                    if (timer !== mine) return Effect.void;
                    mine.fired = true;
                    timer = undefined;
                    // Run the handler in its own scoped fiber so replacing a later alarm
                    // cannot interrupt it, while `evict` (closing `scope`) still does.
                    return Effect.asVoid(spawn(restore(fire)));
                  }),
                ),
              ),
            ),
          );
          if (timer === mine) mine.fiber = fiber;
          else if (!mine.fired) yield* Fiber.interrupt(fiber);
        });
        const callbacks = storageCallbacks(storage, {
          get: Effect.sync(() => timer?.at ?? null),
          set,
        });
        // An alarm set before the object was evicted still fires.
        if (saved.alarm !== undefined) yield* set(saved.alarm);
        return {
          state: {
            storage,
            // A host's own storage holds its transactions on the input gate, as the host does.
            exclusive: (effect) =>
              options.storage !== undefined
                ? inputGate!.exclusive(effect)
                : gate.withPermits(1)(effect),
            waitUntil: (effect) => Effect.asVoid(Effect.forkIn(effect, scope)),
          } satisfies DurableObjects.ObjectStateShape,
          runtime: {
            Type: "Sim",
            id,
            env: {},
            get: () => Effect.undefined,
            set: (key: string) => Effect.succeed(key),
          } as RuntimeContext["Service"],
          callbacks: callbacks.callbacks,
        };
      });
      built = Effect.gen(function* () {
        const { state, runtime, callbacks } = yield* services;
        const record = yield* classes.get(cls)!.pipe(
          asCall,
          Effect.provideService(DurableObjects.ObjectState, state),
          // A host's own storage refuses a stale copy's writes, as that host says.
          options.storage === undefined
            ? (effect) => effect
            : Effect.provideService(WorkLeases, instanceWorkLeases),
          Effect.provideService(RuntimeContext, runtime),
          Effect.provideService(Scope.Scope, scope),
          Effect.provide(callbacks),
        );
        // Each call runs as its own event, with the instance's runtime.
        const methods: Record<string, unknown> = {};
        for (const [method, value] of Object.entries(record)) {
          methods[method] =
            typeof value === "function"
              ? (...args: ReadonlyArray<unknown>) => {
                  const result = (value as (...args: ReadonlyArray<unknown>) => unknown)(...args);
                  return Effect.isEffect(result)
                    ? Effect.scoped(
                        (result as Effect.Effect<unknown, unknown, RuntimeContext>).pipe(
                          asCall,
                          Effect.provideService(RuntimeContext, runtime),
                        ),
                      )
                    : result;
                }
              : value;
        }
        return methods;
      }).pipe(Effect.cached, Effect.runSync);
      instances.set(id, built);
    }
    return built;
  };
  const namespace = (cls: string): DurableObjects.Namespace => ({
    getByName: (name) =>
      new Proxy({} as DurableObjects.Stub, {
        get:
          (_, method: string) =>
          (...args: ReadonlyArray<unknown>) => {
            const run = Effect.flatMap(instance(cls, name), (methods) => {
              const call = methods[method] as (
                ...args: ReadonlyArray<unknown>
              ) => Effect.Effect<unknown, unknown>;
              return call(...structuredClone(args)).pipe(
                Effect.map((result) => (result === undefined ? result : structuredClone(result))),
              );
            });
            return options.intercept === undefined
              ? run
              : options.intercept({ cls, method, args }, run);
          },
      }),
  });
  /** Run each object with an alarm again when its alarm is due. */
  const wake = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    for (const saved of disk.objects.values()) {
      if (saved.alarm === undefined) continue;
      const { cls, name } = saved;
      yield* Effect.sleep(Math.max(0, saved.alarm - now)).pipe(
        Effect.andThen(Effect.suspend(() => instance(cls, name))),
        Effect.forkDetach,
      );
    }
  });
  /** Stop every object for good: a host on newer code takes over the disk, and wakes them. */
  const stop = Effect.gen(function* () {
    for (const scope of scopes.values()) yield* Scope.close(scope, Exit.void);
    scopes.clear();
    instances.clear();
  });
  /**
   * Evict every object: what it held in memory is gone, and its storage and
   * alarm stay. An object with an alarm runs again when the alarm is due.
   */
  const evict = Effect.andThen(stop, wake);
  /** Call a method of one object directly, as another object would: JSON in, JSON out. */
  const call = (cls: string, name: string, method: string, ...args: ReadonlyArray<unknown>) =>
    (
      namespace(cls).getByName(name) as unknown as Record<
        string,
        (...args: ReadonlyArray<unknown>) => Effect.Effect<unknown, unknown>
      >
    )[method]!(...args);
  const host: DurableObjects.Host = {
    declare: (model, cls, impl) =>
      Effect.sync(() => {
        const name = DurableObjects.className(model.modelName, cls);
        classes.set(name, impl);
        return namespace(name);
      }),
    lookup: (model, cls) => namespace(DurableObjects.className(model.modelName, cls)),
    claimKey: Effect.sync(() => ({})),
  };
  return { host, evict, stop, wake, disk, call };
};
