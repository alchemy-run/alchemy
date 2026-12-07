/**
 * How fast a Domain platform delivers an aggregate's events, one case per
 * shape of delivery, run on every platform like the conformance suite. A
 * case imports each instance's events in one command, so the commit is one
 * write and what is timed is delivery: from the last import's reply until
 * every target has every event, timed from the first import (delivery starts
 * while later instances still import). The shapes are `latency-model.ts`'s:
 *
 * - `one`: a view keyed by its aggregate, from one instance, then from many at once;
 * - `four`: four views of one aggregate;
 * - `chain`: a view fed by a view;
 * - `shared`: many instances into one key, keyed by a value (`keyOf`);
 * - `spread`: one event routed to four keys (`keyOf` routes);
 * - `logged`: a projection appending to a stream.
 *
 * Each case fails below its floor (`floor`, events a second per key), and
 * prints a `BENCH` line of JSON. `DOMAIN_BENCH_EVENTS` (default 500) sets the
 * events per case, and `DOMAIN_BENCH_INSTANCES` (default 20) the instances
 * of the cases that run many.
 */
import { expect } from "@alchemy.run/test";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Schedule from "effect/Schedule";

type TestFn = (
  name: string,
  effect: Effect.Effect<void, any, any>,
  options?: { readonly timeout?: number; readonly tags?: ReadonlyArray<string> },
) => void;

export type Shape = "one" | "four" | "chain" | "shared" | "spread" | "logged";

export interface ThroughputOptions {
  readonly test: TestFn;
  /** Where the platform runs: on this machine, or in a cloud. */
  readonly kind: "local" | "live";
  /** What the numbers are of: the platform, and where it runs. */
  readonly label: string;
  /** The front's base URL, once it is deployed. */
  readonly url: Effect.Effect<string, any, any>;
  /**
   * The fewest events a second each key must be delivered, below which a
   * case fails: delivery has regressed. One number, or one per shape.
   * @default 50
   */
  readonly floor?: number | Partial<Record<Shape | "many", number>>;
  /** Cases the platform can't run, each named with its reason where it is listed. */
  readonly unsupported?: ReadonlyArray<Shape | "many">;
}

const EVENTS = Number(process.env.DOMAIN_BENCH_EVENTS ?? "500");
const INSTANCES = Number(process.env.DOMAIN_BENCH_INSTANCES ?? "20");
/** How long a case waits for its targets before it fails with what they have. */
const BUDGET_MS = 120_000;
/** How often the targets are read while they fill. */
const POLL_MS = 200;

const get = <T>(base: string, path: string) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const response = yield* client.get(`${base}${path}`);
    if (response.status !== 200) {
      return yield* Effect.fail(
        new Error(`${path} answered ${response.status}: ${yield* response.text}`),
      );
    }
    return (yield* response.json) as T;
  }).pipe(Effect.retry({ schedule: Schedule.spaced("1 second"), times: 3 }));

export interface Delivery {
  /** Events every key must end with, summed over the keys. */
  readonly events: number;
  /** The keys read. */
  readonly keys: number;
  /** How long the imports took to reply. */
  readonly importMs: number;
  /** From the first import until every key had its events. */
  readonly deliveryMs: number;
  /** Events delivered a second, over every key. */
  readonly eventsPerSecond: number;
  /** Events delivered a second, per key. */
  readonly perKey: number;
  /** Events the keys had when the case stopped waiting. */
  readonly delivered: number;
}

/**
 * Import `events` into each of `instances` new instances of `shape` at once,
 * then read the shape's target until each key has them all, or `budget` runs
 * out. A `shared` run's instances all feed one key, `run` itself.
 */
export const delivery = (
  base: string,
  shape: Shape,
  run: string,
  instances: number,
  events: number,
  budget = BUDGET_MS,
) =>
  Effect.gen(function* () {
    const ids = Array.from({ length: instances }, (_, index) => `${run}-${index}`);
    const keys = shape === "shared" ? [run] : ids;
    const expected = shape === "shared" ? instances * events : events;
    const start = yield* Clock.currentTimeMillis;
    yield* Effect.forEach(
      ids,
      (id) =>
        get<{ readonly version: number }>(
          base,
          `/throughput/${id}?shape=${shape}&n=${events}&group=${run}`,
        ).pipe(
          Effect.filterOrFail(
            (reply) => reply.version === events,
            (reply) => new Error(`/throughput/${id} answered ${JSON.stringify(reply)}`),
          ),
        ),
      { concurrency: 6 },
    );
    const imported = yield* Clock.currentTimeMillis;
    const have = new Map<string, number>();
    const read = Effect.suspend(() =>
      Effect.forEach(
        keys.filter((key) => (have.get(key) ?? 0) < expected),
        (key) =>
          Effect.map(get<{ readonly count: number }>(base, `/count/${key}?shape=${shape}`), (got) =>
            have.set(key, got.count),
          ),
        { concurrency: 6, discard: true },
      ),
    );
    const delivered = () => keys.reduce((sum, key) => sum + (have.get(key) ?? 0), 0);
    yield* read.pipe(
      Effect.repeat({
        schedule: Schedule.spaced(`${POLL_MS} millis`),
        until: () => delivered() === keys.length * expected,
        times: Math.ceil(budget / POLL_MS),
      }),
    );
    const deliveryMs = Math.max((yield* Clock.currentTimeMillis) - start, 1);
    const eventsPerSecond = Math.round((delivered() / deliveryMs) * 1000);
    return {
      events: keys.length * expected,
      keys: keys.length,
      importMs: imported - start,
      deliveryMs,
      eventsPerSecond,
      perKey: Math.round(eventsPerSecond / keys.length),
      delivered: delivered(),
    } satisfies Delivery;
  });

/** The cases: a shape, how many instances it imports into, and what the case says. */
const CASES: ReadonlyArray<{
  readonly name: Shape | "many";
  readonly shape: Shape;
  readonly instances: number;
  readonly title: string;
}> = [
  { name: "one", shape: "one", instances: 1, title: "a view keyed by its aggregate" },
  {
    name: "many",
    shape: "one",
    instances: INSTANCES,
    title: `${INSTANCES} instances' views at once`,
  },
  { name: "four", shape: "four", instances: 1, title: "four views of one aggregate" },
  { name: "chain", shape: "chain", instances: 1, title: "a view fed by a view" },
  {
    name: "shared",
    shape: "shared",
    instances: INSTANCES,
    title: `${INSTANCES} instances into one key`,
  },
  { name: "spread", shape: "spread", instances: 1, title: "one event routed to four keys" },
  { name: "logged", shape: "logged", instances: 1, title: "a projection writing a stream" },
];

export const throughput = ({
  test,
  kind,
  label,
  url,
  floor = 50,
  unsupported = [],
}: ThroughputOptions) => {
  for (const { name, shape, instances, title } of CASES) {
    if (unsupported.includes(name)) continue;
    const least = typeof floor === "number" ? floor : (floor[name] ?? 50);
    // A shared key takes every instance's events: split them so it gets `EVENTS`.
    const events = shape === "shared" ? Math.ceil(EVENTS / instances) : EVENTS;
    test(
      `throughput: ${title}`,
      Effect.gen(function* () {
        // Fresh instances on every attempt: a retry must not find the last one's delivered.
        const run = `tp-${crypto.randomUUID().slice(0, 8)}-${name}`;
        const result = yield* delivery(yield* url, shape, run, instances, events);
        yield* Effect.sync(() =>
          console.log(`BENCH ${JSON.stringify({ platform: label, case: name, ...result })}`),
        );
        expect(result.delivered).toBe(result.events);
        expect(result.perKey).toBeGreaterThanOrEqual(least);
      }),
      { timeout: BUDGET_MS + 120_000, tags: [kind] },
    );
  }
};
