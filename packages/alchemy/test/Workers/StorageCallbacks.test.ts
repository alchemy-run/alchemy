import { describe, expect, it } from "@alchemy.run/test";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { type Callback, Callbacks } from "@/Callback.ts";
import { createHostRuntimeContext } from "@/Runtime/Process.ts";
import { RuntimeContext } from "@/RuntimeContext.ts";
import { type CallbackStorage, storageCallbacks } from "@/Workers/StorageCallbacks.ts";

/**
 * An instance's storage, in memory, and the time its one alarm is set for.
 * A new instance of the same object passes the last one's `rows` and `alarm`.
 */
const makeInstance = (
  options: {
    readonly transactional?: boolean;
    readonly rows?: Map<string, unknown>;
    readonly alarm?: { at: number | null };
  } = {},
) => {
  const rows = options.rows ?? new Map<string, unknown>();
  const storage: CallbackStorage = {
    get: <T>(key: string) => Effect.sync(() => rows.get(key) as T | undefined),
    put: (key, value) => Effect.sync(() => void rows.set(key, value)),
    delete: (key) => Effect.sync(() => rows.delete(key)),
    list: <T>({ prefix }: { readonly prefix: string }) =>
      Effect.sync(
        () =>
          new Map([...rows].filter(([key]) => key.startsWith(prefix))) as unknown as Map<string, T>,
      ),
  };
  const alarm = options.alarm ?? { at: null as number | null };
  const callbacks = storageCallbacks(storage, {
    set: (at) => Effect.sync(() => void (alarm.at = at)),
    get: Effect.sync(() => alarm.at),
    transactional: options.transactional,
  });
  /** The alarm going off: it is cleared as its handler starts. */
  const ring = Effect.suspend(() => {
    alarm.at = null;
    return callbacks.fire;
  });
  const jobs = () =>
    [...rows].flatMap(([key, job]) =>
      key.startsWith("cb:") ? [job as { readonly attempts: number; readonly due: number }] : [],
    );
  return { callbacks, jobs, alarm, rows, ring };
};

// A job is scheduled where a deployed runtime would schedule it.
const inRuntime = Effect.provideService(
  RuntimeContext,
  createHostRuntimeContext("Test.Host")("Callbacks"),
);

describe("storageCallbacks", { tags: ["unit", "local"] }, () => {
  it.live("a job whose run is cut off keeps its retry budget, and runs again when woken", () =>
    Effect.gen(function* () {
      const { callbacks, jobs } = makeInstance();
      let runs = 0;
      const callback = yield* Effect.flatMap(Callbacks, (factory) =>
        factory.make("drain", () =>
          Effect.suspend(() => {
            runs += 1;
            // The first run is cut off, as a runner that shuts down cuts its drains.
            return runs === 1 ? Effect.interrupt : Effect.void;
          }),
        ),
      ).pipe(Effect.provide(callbacks.callbacks));
      yield* callback.schedule("job", { after: 0, payload: {} }).pipe(inRuntime);
      const [scheduled] = jobs();

      const cut = yield* Effect.exit(callbacks.fire);
      expect(Exit.isFailure(cut)).toBe(true);
      expect(runs).toBe(1);
      // Not a failed attempt: still due now, with no backoff to wait out.
      expect(jobs()).toEqual([scheduled]);

      yield* callbacks.fire;
      expect(runs).toBe(2);
      expect(jobs()).toEqual([]);
    }),
  );

  it.live(
    "a wake runs its handler on the alarm, with no job, where the alarm is transactional",
    () =>
      Effect.gen(function* () {
        const plain = makeInstance();
        expect(
          (yield* Effect.provide(Callbacks, plain.callbacks.callbacks)).makeWake,
        ).toBeUndefined();

        const { callbacks, jobs, alarm, ring } = makeInstance({ transactional: true });
        let runs = 0;
        const wake = yield* Effect.flatMap(Callbacks, (factory) =>
          factory.makeWake!(
            "drain",
            Effect.sync(() => void (runs += 1)),
          ),
        ).pipe(Effect.provide(callbacks.callbacks));
        const before = Date.now();
        yield* wake.wake.pipe(inRuntime);
        expect(jobs()).toEqual([]);
        expect(alarm.at).toBeGreaterThanOrEqual(before);
        expect(alarm.at).toBeLessThanOrEqual(Date.now());

        yield* ring;
        expect(runs).toBe(1);
        expect(alarm.at).toBeNull();
      }),
  );

  it.live("a wake asked for while the wakes run sets the alarm at once, ahead of a later job", () =>
    Effect.gen(function* () {
      const { callbacks, alarm, ring } = makeInstance({ transactional: true });
      let runs = 0;
      let again: Effect.Effect<void> = Effect.void;
      const { wake, later } = yield* Effect.gen(function* () {
        const factory = yield* Callbacks;
        const later = yield* factory.make("later", () => Effect.void);
        const wake = yield* factory.makeWake!(
          "drain",
          Effect.suspend(() => {
            runs += 1;
            // The first run sees a commit that wakes it again.
            return runs === 1 ? again : Effect.void;
          }),
        );
        return { wake, later };
      }).pipe(Effect.provide(callbacks.callbacks));
      again = Effect.ignore(wake.wake.pipe(inRuntime));
      yield* later.schedule("job", { after: "1 hour", payload: {} }).pipe(inRuntime);
      yield* wake.wake.pipe(inRuntime);

      const before = Date.now();
      yield* ring;
      expect(runs).toBe(1);
      // Not the job's hour: the wake asked for during the pass runs next.
      expect(alarm.at).toBeLessThanOrEqual(Date.now());
      expect(alarm.at).toBeGreaterThanOrEqual(before);
      yield* ring;
      expect(runs).toBe(2);
    }),
  );

  it.live("an alarm a wake set on an earlier instance runs the wakes on the next", () =>
    Effect.gen(function* () {
      const first = makeInstance({ transactional: true });
      const wake = yield* Effect.flatMap(Callbacks, (factory) =>
        factory.makeWake!("drain", Effect.void),
      ).pipe(Effect.provide(first.callbacks.callbacks));
      yield* wake.wake.pipe(inRuntime);

      // The instance is gone; the next one has the same storage and alarm.
      const next = makeInstance({ transactional: true, rows: first.rows, alarm: first.alarm });
      let runs = 0;
      yield* Effect.flatMap(Callbacks, (factory) =>
        factory.makeWake!(
          "drain",
          Effect.sync(() => void (runs += 1)),
        ),
      ).pipe(Effect.provide(next.callbacks.callbacks));
      yield* next.ring;
      expect(runs).toBe(1);
    }),
  );

  it.live("a job whose run fails waits out a backoff", () =>
    Effect.gen(function* () {
      const { callbacks, jobs } = makeInstance();
      const callback = yield* Effect.flatMap(Callbacks, (factory) =>
        factory.make("drain", () => Effect.die(new Error("boom"))),
      ).pipe(Effect.provide(callbacks.callbacks));
      yield* callback.schedule("job", { after: 0, payload: {} }).pipe(inRuntime);
      const before = Date.now();
      yield* callbacks.fire;
      const [job] = jobs();
      expect(job?.attempts).toBe(1);
      expect(job!.due).toBeGreaterThanOrEqual(before + 2_000);
    }),
  );

  it.live("a wake arriving as a pass finishes runs a job staged during that pass", () =>
    Effect.gen(function* () {
      const rows = new Map<string, unknown>();
      const storage: CallbackStorage = {
        get: <T>(key: string) => Effect.sync(() => rows.get(key) as T | undefined),
        put: (key, value) => Effect.sync(() => void rows.set(key, value)),
        delete: (key) => Effect.sync(() => rows.delete(key)),
        list: <T>({ prefix }: { readonly prefix: string }) =>
          Effect.sync(
            () =>
              new Map([...rows].filter(([key]) => key.startsWith(prefix))) as unknown as Map<
                string,
                T
              >,
          ),
      };
      const alarm = { at: null as number | null };
      let fireAgain = false;
      const callbacks = storageCallbacks(storage, {
        // Simulates an alarm firing synchronously/immediately while `pass` is finishing.
        set: (at) =>
          Effect.suspend(() => {
            alarm.at = at;
            if (!fireAgain) return Effect.void;
            fireAgain = false;
            return callbacks.fire;
          }),
        get: Effect.sync(() => alarm.at),
      });
      const seen: Array<number> = [];
      let callback!: Callback<{ readonly n: number }>;
      callback = yield* Effect.flatMap(Callbacks, (factory) =>
        factory.make("drain", (payload: { readonly n: number }) =>
          Effect.gen(function* () {
            seen.push(payload.n);
            if (payload.n === 1) {
              fireAgain = true;
              yield* callback
                .schedule("job", { after: 0, payload: { n: 2 } })
                .pipe(inRuntime, Effect.orDie);
            }
          }),
        ),
      ).pipe(Effect.provide(callbacks.callbacks));

      yield* callback.schedule("job", { after: 0, payload: { n: 1 } }).pipe(inRuntime);
      yield* callbacks.fire;
      expect(seen).toEqual([1, 2]);
      expect([...rows.keys()].filter((key) => key.startsWith("cb:"))).toEqual([]);
    }),
  );
});
