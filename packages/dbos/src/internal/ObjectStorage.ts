import { deserialize, serialize } from "node:v8";
import type { DurableObjectState } from "@dbos-inc/dbos-sdk";
import type { ListOptions, ObjectStorage } from "alchemy/Workers/ObjectHost";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";

const encode = (value: unknown) => serialize(value).toString("base64");
const decode = <T>(value: string) => deserialize(Buffer.from(value, "base64")) as T;

type Writes = Map<string, string | null>;

interface Transaction {
  readonly state: DurableObjectState;
  readonly parent: Transaction | undefined;
  readonly lock: Semaphore.Semaphore;
  writes: Writes;
  open: boolean;
}

const CurrentTransaction = Context.Reference<Transaction | undefined>(
  "DBOS/ObjectStorage/CurrentTransaction",
  { defaultValue: () => undefined },
);

/** One DBOS state entry per storage key. The queue serializes calls to this object. */
export const makeStorage = (state: DurableObjectState) =>
  Effect.gen(function* () {
    const lock = yield* Semaphore.make(1);

    // Each transaction holds its parent's lock and has its own for parallel fibers
    // inside it. A fiber that outlives the transaction rejoins the enclosing one.
    const run = <A, E, R>(
      body: (tx: Transaction | undefined) => Effect.Effect<A, E, R>,
    ): Effect.Effect<A, E, R> =>
      Effect.flatMap(CurrentTransaction, (current) => {
        let tx = current;
        while (tx && (!tx.open || tx.state !== state)) tx = tx.parent;
        return (tx?.lock ?? lock).withPermits(1)(
          Effect.suspend(() => (tx && !tx.open ? run(body) : body(tx))),
        );
      });

    // DBOS can set many keys atomically but only clear one. Commit deletions as
    // null alongside the writes. Even if cleanup stops, reads skip those rows.
    const commit = (writes: Writes) =>
      Effect.gen(function* () {
        if (writes.size === 0) return;
        if (writes.size === 1) {
          const [key, value] = writes.entries().next().value!;
          return yield* Effect.promise(() =>
            value === null ? state.clear(key) : state.set(key, value),
          );
        }
        const values = Object.fromEntries(writes);
        yield* Effect.promise(() => state.setMany(values));
        for (const [key, value] of writes) {
          if (value === null) yield* Effect.promise(() => state.clear(key));
        }
      }).pipe(Effect.uninterruptible);

    const write = (tx: Transaction | undefined, writes: Writes) => {
      if (!tx) return commit(writes);
      for (const [key, value] of writes) tx.writes.set(key, value);
      return Effect.void;
    };

    const read = (tx: Transaction | undefined, keys: string[]) =>
      Effect.gen(function* () {
        const missing = keys.filter((key) => !tx?.writes.has(key));
        const rows: Record<string, unknown> =
          missing.length === 0 ? {} : yield* Effect.promise(() => state.getMany(missing));
        const found = new Map<string, string>();
        for (const key of keys) {
          const value = tx?.writes.has(key) ? tx.writes.get(key) : rows[key];
          if (typeof value === "string") found.set(key, value);
        }
        return found;
      });

    // Keep jobs out of user storage, including list() and uncommitted reads.
    // Both namespaces still share one transaction and commit with one setMany.
    const namespace = (space: string): ObjectStorage => {
      const row = (key: string) => space + JSON.stringify(key);
      function remove(key: string): Effect.Effect<boolean>;
      function remove(keys: ReadonlyArray<string>): Effect.Effect<number>;
      function remove(keys: string | ReadonlyArray<string>) {
        return run((tx) =>
          Effect.gen(function* () {
            const found = yield* read(
              tx,
              typeof keys === "string" ? [row(keys)] : [...new Set(keys)].map(row),
            );
            yield* write(tx, new Map([...found.keys()].map((key) => [key, null])));
            return typeof keys === "string" ? found.size > 0 : found.size;
          }),
        );
      }

      return {
        get: <T>(key: string) =>
          run((tx) =>
            Effect.gen(function* () {
              const name = row(key);
              const value = tx?.writes.has(name)
                ? tx.writes.get(name)
                : yield* Effect.promise(() => state.get<string | null>(name));
              return value == null ? undefined : decode<T>(value);
            }),
          ),
        put: (keyOrEntries: string | Record<string, unknown>, value?: unknown) =>
          run((tx) => {
            const entries =
              typeof keyOrEntries === "string" ? { [keyOrEntries]: value } : keyOrEntries;
            return write(
              tx,
              new Map(Object.entries(entries).map(([key, v]) => [row(key), encode(v)])),
            );
          }),
        delete: remove,
        list: <T>({ prefix, start, startAfter, end, reverse, limit }: ListOptions = {}) =>
          run((tx) =>
            Effect.gen(function* () {
              const names = new Set(yield* Effect.promise(() => state.keys()));
              for (const name of tx?.writes.keys() ?? []) names.add(name);
              const ordered = [...names]
                .filter((name) => name.startsWith(space))
                .map((name) => JSON.parse(name.slice(space.length)) as string)
                .filter(
                  (key) =>
                    (prefix === undefined || key.startsWith(prefix)) &&
                    (start === undefined || key >= start) &&
                    (startAfter === undefined || key > startAfter) &&
                    (end === undefined || key < end),
                )
                .sort();
              if (reverse) ordered.reverse();
              // A deleted row doesn't count towards the limit. Fetch only the
              // values needed to fill this page, in the order the caller asked for.
              const result = new Map<string, T>();
              const take = Math.floor(limit ?? ordered.length);
              for (let i = 0; i < ordered.length && result.size < take;) {
                const page = ordered.slice(i, i + take - result.size);
                const values = yield* read(tx, page.map(row));
                for (const key of page) {
                  const value = values.get(row(key));
                  if (value !== undefined) result.set(key, decode<T>(value));
                }
                i += page.length;
              }
              return result;
            }),
          ),
        transaction: (effect) =>
          run((parent) =>
            Effect.gen(function* () {
              const tx: Transaction = {
                state,
                parent: yield* CurrentTransaction,
                lock: yield* Semaphore.make(1),
                writes: new Map(parent?.writes),
                open: true,
              };
              const result = yield* effect.pipe(
                Effect.provideService(CurrentTransaction, tx),
                Effect.ensuring(
                  tx.lock.withPermits(1)(
                    Effect.sync(() => {
                      tx.open = false;
                    }),
                  ),
                ),
              );
              if (parent) parent.writes = tx.writes;
              else yield* commit(tx.writes);
              return result;
            }),
          ),
      };
    };
    return { storage: namespace("kv:"), jobs: namespace("jobs:") };
  });
