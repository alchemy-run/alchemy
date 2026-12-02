import * as Pi from "@alchemy.run/pi";
import { describe, expect, it } from "@alchemy.run/test";
import type { Storage as PiStorage } from "@earendil-works/pi-durable";
import { registerStorageConformance } from "@earendil-works/pi-durable/testing";
import { Callbacks } from "alchemy/Callback";
import {
  type ListOptions,
  type ObjectStorage,
  ObjectState,
  type ObjectStateShape,
} from "alchemy/Workers/ObjectHost";
import * as Effect from "effect/Effect";

const tags = ["unit"];

/**
 * An object's storage in a Map, its values stored as JSON as the cluster's
 * Postgres stores them. `transaction` writes nothing until it succeeds.
 */
const memoryObjectStorage = (rows = new Map<string, string>()): ObjectStorage => {
  let pending: Map<string, string | undefined> | undefined;
  const read = (key: string) => (pending?.has(key) ? pending.get(key) : rows.get(key));
  const write = (key: string, value: string | undefined) => {
    if (pending !== undefined) pending.set(key, value);
    else if (value === undefined) rows.delete(key);
    else rows.set(key, value);
  };
  return {
    get: <T>(key: string) =>
      Effect.sync(() => {
        const value = read(key);
        return value === undefined ? undefined : (JSON.parse(value) as T);
      }),
    put: ((keyOrEntries: string | Record<string, unknown>, value?: unknown) =>
      Effect.sync(() => {
        const entries = typeof keyOrEntries === "string" ? { [keyOrEntries]: value } : keyOrEntries;
        for (const [key, entry] of Object.entries(entries)) write(key, JSON.stringify(entry));
      })) as ObjectStorage["put"],
    delete: ((keyOrKeys: string | ReadonlyArray<string>) =>
      Effect.sync(() => {
        const keys = typeof keyOrKeys === "string" ? [keyOrKeys] : keyOrKeys;
        let deleted = 0;
        for (const key of keys) {
          if (read(key) !== undefined) deleted++;
          write(key, undefined);
        }
        return typeof keyOrKeys === "string" ? deleted > 0 : deleted;
      })) as ObjectStorage["delete"],
    list: <T>({ prefix = "", startAfter, limit }: ListOptions = {}) =>
      Effect.sync(() => {
        const keys = [...rows.keys()]
          .filter((key) => key.startsWith(prefix) && (startAfter === undefined || key > startAfter))
          .sort()
          .slice(0, limit);
        return new Map(keys.map((key) => [key, JSON.parse(rows.get(key)!) as T]));
      }),
    transaction: (effect) =>
      Effect.suspend(() => {
        pending = new Map();
        return effect.pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              for (const [key, value] of pending!) {
                if (value === undefined) rows.delete(key);
                else rows.set(key, value);
              }
            }),
          ),
          Effect.ensuring(Effect.sync(() => (pending = undefined))),
        );
      }),
  };
};

const stateOf = (storage: ObjectStorage): ObjectStateShape => ({
  storage,
  exclusive: (effect) => effect,
  waitUntil: () => Effect.void,
});

/** The instance storage `Pi.ObjectStorage` gives an object with `storage`. */
const instanceIn = (storage: ObjectStorage, callbacks = true) =>
  Effect.gen(function* () {
    return yield* (yield* Pi.Storage).instance;
  }).pipe(
    Effect.provide(Pi.ObjectStorage),
    Effect.provideService(ObjectState, stateOf(storage)),
    callbacks
      ? Effect.provideService(Callbacks, { make: () => Effect.die("unused") as never })
      : (effect) => effect,
  );

const openIn = (storage: ObjectStorage, prefix = "pi_") =>
  Effect.runPromise(Effect.flatMap(instanceIn(storage), (instance) => instance.open(prefix)));

registerStorageConformance(
  { describe: (name, suite) => describe(name, { tags }, suite), expect, it },
  "Pi.ObjectStorage",
  async (use) => {
    const storage = await openIn(memoryObjectStorage());
    await use(storage);
  },
);

/**
 * The same cases, each read answered by a storage opened again on the
 * object's rows: what a commit stored is all an object that starts again
 * has, and it must answer as the storage that made it.
 */
registerStorageConformance(
  { describe: (name, suite) => describe(name, { tags }, suite), expect, it },
  "Pi.ObjectStorage, opened again for every read",
  async (use) => {
    const rows = new Map<string, string>();
    const object = memoryObjectStorage(rows);
    const writer = await openIn(object);
    // Once the writer is closed, it answers every call: with a refusal.
    let closed = false;
    const reopened = new Proxy(writer, {
      get: (target, property, receiver) => {
        const method = Reflect.get(target, property, receiver);
        if (typeof method !== "function") return method;
        if (closed || property === "commit" || property === "mintId" || property === "close") {
          if (property === "close") closed = true;
          return (method as (...args: never[]) => unknown).bind(target);
        }
        return async (...args: never[]) => {
          const fresh = await openIn(object);
          return (Reflect.get(fresh, property) as (...args: never[]) => unknown).apply(fresh, args);
        };
      },
    }) as PiStorage;
    await use(reopened);
  },
);

describe("Pi.ObjectStorage", { tags }, () => {
  it("keeps the object's id with it", async () => {
    const rows = new Map<string, string>();
    const first = await Effect.runPromise(instanceIn(memoryObjectStorage(rows)));
    const again = await Effect.runPromise(instanceIn(memoryObjectStorage(rows)));
    expect(first.id).toBeTruthy();
    expect(again.id).toBe(first.id);
    const other = await Effect.runPromise(instanceIn(memoryObjectStorage()));
    expect(other.id).not.toBe(first.id);
  });

  it("arms the object's alarm where the host gives it callbacks", async () => {
    const withCallbacks = await Effect.runPromise(instanceIn(memoryObjectStorage()));
    expect(withCallbacks.evictable).toBe(true);
    expect(withCallbacks.callbacks).toBeDefined();
    const without = await Effect.runPromise(instanceIn(memoryObjectStorage(), false));
    expect(without.evictable).toBe(false);
    expect(without.callbacks).toBeUndefined();
  });

  it("keeps the harness's values in the object's storage", async () => {
    const rows = new Map<string, string>();
    const first = await Effect.runPromise(instanceIn(memoryObjectStorage(rows)));
    await Effect.runPromise(first.values!.put("who", "alice"));
    const again = await Effect.runPromise(instanceIn(memoryObjectStorage(rows)));
    expect(await Effect.runPromise(again.values!.get("who"))).toBe("alice");
  });

  it("can't be opened outside an object", async () => {
    const instance = await Effect.runPromise(
      Effect.gen(function* () {
        return yield* (yield* Pi.Storage).instance;
      }).pipe(Effect.provide(Pi.ObjectStorage)),
    );
    expect(instance.id).toBe("");
    const opened = await Effect.runPromise(Effect.result(instance.open("pi_")));
    expect(opened._tag).toBe("Failure");
  });
});
