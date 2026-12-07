/**
 * How fast a Domain platform carries an aggregate's events to its views. A
 * counter imports its events in one command, so the commit is one write and
 * what is timed is delivery: from the import's reply until `CounterTotal`
 * has every event. A counter's events also reach its other views and
 * projections (see `model.ts`), as an application's do.
 *
 * - `depth`: `DOMAIN_BENCH_DEPTH` (default 1000) events into one counter, the
 *   ordered path to one view key.
 * - `width`: `DOMAIN_BENCH_WIDTH` (default `20x50`, counters x events) imported
 *   at once, many view keys filling side by side.
 *
 * Each cell prints a `BENCH` line of JSON; the run ends with a table.
 */
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Schedule from "effect/Schedule";

type TestFn = (
  name: string,
  effect: Effect.Effect<void, any, any>,
  options?: { readonly timeout?: number; readonly tags?: ReadonlyArray<string> },
) => void;

export interface ThroughputOptions {
  readonly test: TestFn;
  /** Where the platform runs: on this machine, or in a cloud. */
  readonly kind: "local" | "live";
  /** What the numbers are of: the platform, and where it runs. */
  readonly label: string;
  /** The front's base URL, once it is deployed. */
  readonly url: Effect.Effect<string, any, any>;
}

const DEPTH = Number(process.env.DOMAIN_BENCH_DEPTH ?? "1000");
const [WIDTH_COUNTERS, WIDTH_EVENTS] = (process.env.DOMAIN_BENCH_WIDTH ?? "20x50")
  .split("x")
  .map(Number) as [number, number];
/** The longest a cell waits for its views, before it reports what it has. */
const BUDGET_MS = 120_000;
/** How often the views are read while they fill. */
const POLL = "200 millis";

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
  /** Events imported across the counters. */
  readonly events: number;
  /** How long the imports took to reply. */
  readonly importMs: number;
  /** From the last import's reply until every view key had its events. */
  readonly deliveryMs: number;
  /** Events delivered per second of `deliveryMs`. */
  readonly eventsPerSecond: number;
  /** Events the views had when the cell stopped waiting. */
  readonly delivered: number;
}

/**
 * Import `events` into each of `counters` new counters at once, then read
 * `CounterTotal` until each has them all, or `budget` runs out.
 */
export const delivery = (
  base: string,
  run: string,
  counters: number,
  events: number,
  budget = BUDGET_MS,
) =>
  Effect.gen(function* () {
    const ids = Array.from({ length: counters }, (_, index) => `${run}-${index}`);
    const start = yield* Clock.currentTimeMillis;
    yield* Effect.forEach(
      ids,
      (id) =>
        get<{ readonly version: number }>(base, `/import/${id}?n=${events}`).pipe(
          Effect.filterOrFail(
            (reply) => reply.version === events,
            (reply) => new Error(`/import/${id} answered ${JSON.stringify(reply)}`),
          ),
        ),
      { concurrency: 6 },
    );
    const imported = yield* Clock.currentTimeMillis;
    const have = new Map<string, number>();
    const read = Effect.forEach(
      ids.filter((id) => (have.get(id) ?? 0) < events),
      (id) =>
        Effect.map(get<{ readonly increments: number }>(base, `/total/${id}`), (view) =>
          have.set(id, view.increments),
        ),
      { concurrency: 6, discard: true },
    );
    const delivered = () => ids.reduce((sum, id) => sum + (have.get(id) ?? 0), 0);
    yield* Effect.suspend(() => read).pipe(
      Effect.repeat({
        schedule: Schedule.spaced(POLL),
        until: () => delivered() === counters * events,
        times: Math.ceil(budget / 200),
      }),
    );
    const done = yield* Clock.currentTimeMillis;
    const deliveryMs = done - imported;
    return {
      events: counters * events,
      importMs: imported - start,
      deliveryMs,
      eventsPerSecond: Math.round((delivered() / Math.max(deliveryMs, 1)) * 1000),
      delivered: delivered(),
    } satisfies Delivery;
  });

export const throughput = ({ test, kind, label, url }: ThroughputOptions) =>
  test(
    `throughput: how fast an aggregate's events reach its views (${label})`,
    Effect.gen(function* () {
      const base = yield* url;
      const run = `tp-${crypto.randomUUID().slice(0, 8)}`;
      const rows: Array<Record<string, string | number>> = [];
      const cell = (name: string, counters: number, events: number) =>
        Effect.gen(function* () {
          const result = yield* delivery(base, `${run}-${name}`, counters, events);
          const row = { platform: label, cell: name, counters, ...result };
          rows.push(row);
          yield* Effect.sync(() => console.log(`BENCH ${JSON.stringify(row)}`));
        });
      yield* cell("depth", 1, DEPTH);
      yield* cell("width", WIDTH_COUNTERS, WIDTH_EVENTS);
      yield* Effect.sync(() => console.table(rows));
    }),
    { timeout: 2 * BUDGET_MS + 300_000, tags: [kind] },
  );
