/**
 * How long after its commit an event reaches what it feeds, on a Domain
 * platform, under load. The `Lagged` shape's `LagMeter` projection (see
 * `latency-model.ts`) times each input against its envelope's commit time
 * when delivery hands it over, by the server's clocks: no client's clock or
 * round trip is in the numbers. What the numbers show is buffering: an event
 * committed while a batch is on its way waits for that batch, so lag grows
 * with load until delivery keeps up again.
 *
 * - `steady`: `rate` events a second, spread over instances that each send at
 *   most `LANE_RATE` a second, for `DOMAIN_LAG_SECONDS` (default 10). The
 *   rates are `DOMAIN_LAG_RATES` (default `10,100,400`).
 * - `burst`: `n` events imported into one instance at once, for each of
 *   `DOMAIN_LAG_BURSTS` (default `1000`): the last waits for every batch
 *   before it.
 *
 * Every instance first commits one event and waits for it, so a cell measures
 * instances that are already running. Those first events' lag is the cold
 * start, and is reported apart as `cold` (p50 and max).
 *
 * Each cell prints a `BENCH` line of JSON, and fails if an event never
 * reaches the meter or its p99 is over the platform's `ceiling`.
 */
import { expect } from "@alchemy.run/test";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import { summarize } from "./latency.ts";

type TestFn = (
  name: string,
  effect: Effect.Effect<void, any, any>,
  options?: { readonly timeout?: number; readonly tags?: ReadonlyArray<string> },
) => void;

export type LagCell = "steady" | "burst";

export interface LagOptions {
  readonly test: TestFn;
  /** Where the platform runs: on this machine, or in a cloud. */
  readonly kind: "local" | "live";
  /** What the numbers are of: the platform, and where it runs. */
  readonly label: string;
  /** The front's base URL, once it is deployed. */
  readonly url: Effect.Effect<string, any, any>;
  /**
   * The highest p99 lag a cell may have, in milliseconds, above which it
   * fails: delivery has regressed. One number, or one per cell.
   * @default 30_000
   */
  readonly ceiling?: number | Partial<Record<LagCell, number>>;
}

const SECONDS = Number(process.env.DOMAIN_LAG_SECONDS ?? "10");
const RATES = (process.env.DOMAIN_LAG_RATES ?? "10,100,400").split(",").map(Number);
const BURSTS = (process.env.DOMAIN_LAG_BURSTS ?? "1000").split(",").map(Number);
/** The most commands a second one instance sends: one lane, one command at a time. */
const LANE_RATE = 10;
/** The most commands one request sends: under a Worker's subrequest limit. */
const LANE_COMMANDS = 200;
/** How long the meter may take to time every event, after the load ends. */
const BUDGET_SECONDS = 60;

const Sent = Schema.Struct({ sendMs: Schema.Number });
const Samples = Schema.Struct({ samples: Schema.Array(Schema.Number) });

const get = <S extends Schema.Top>(schema: S, base: string, path: string) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const response = yield* client.get(`${base}${path}`);
    if (response.status !== 200) {
      return yield* Effect.fail(
        new Error(`${path} answered ${response.status}: ${yield* response.text}`),
      );
    }
    return yield* Schema.decodeUnknownEffect(schema)(yield* response.json);
  });

export const lag = ({ test, kind, label, url, ceiling = 30_000 }: LagOptions) => {
  const ceilingOf = (cell: LagCell) =>
    typeof ceiling === "number" ? ceiling : (ceiling[cell] ?? 30_000);

  /** Load the instances, lane by lane, then collect and report every sample. */
  const run = (
    cell: LagCell,
    name: string,
    lanes: ReadonlyArray<{ readonly id: string; readonly query: string; readonly n: number }>,
  ) =>
    Effect.gen(function* () {
      const base = yield* url;
      // A just-deployed Worker can answer its platform's 404 page for a while.
      // Wait it out with a read, which sends nothing: retrying `/lag` would
      // send a lane's commands twice.
      yield* get(Samples, base, `/lagged/${lanes[0]!.id}-ready?n=0&budget=1`).pipe(
        Effect.retry({ schedule: Schedule.spaced("1 second"), times: 30 }),
      );
      const lagged = (lane: (typeof lanes)[number], n: number) =>
        get(Samples, base, `/lagged/${lane.id}?n=${n}&budget=${BUDGET_SECONDS}`).pipe(
          Effect.retry({ schedule: Schedule.spaced("1 second"), times: 3 }),
        );
      // Start every instance, and its projection's, with one event.
      yield* Effect.forEach(lanes, (lane) => get(Sent, base, `/lag/${lane.id}?n=1&rate=1`), {
        concurrency: "unbounded",
      });
      const cold = yield* Effect.forEach(lanes, (lane) => lagged(lane, 1), { concurrency: 8 });
      const sent = yield* Effect.forEach(
        lanes,
        (lane) => get(Sent, base, `/lag/${lane.id}?${lane.query}`),
        { concurrency: "unbounded" },
      );
      const read = yield* Effect.forEach(lanes, (lane) => lagged(lane, lane.n + 1), {
        concurrency: 8,
      });
      const samples = read.flatMap((lane) => lane.samples.slice(1));
      const starts = summarize(cold.flatMap((lane) => lane.samples.slice(0, 1)));
      const events = lanes.reduce((sum, lane) => sum + lane.n, 0);
      const sendMs = Math.max(...sent.map((lane) => lane.sendMs));
      const row = {
        platform: label,
        cell: name,
        events,
        instances: lanes.length,
        rate: Math.round((events / sendMs) * 1000),
        ...summarize(samples),
        cold: { p50: starts.p50, max: starts.max },
      };
      console.log(`BENCH ${JSON.stringify(row)}`);
      expect(samples.length).toBe(events);
      expect(row.p99).toBeLessThanOrEqual(ceilingOf(cell));
    });

  for (const rate of RATES) {
    const events = rate * SECONDS;
    const instances = Math.max(Math.ceil(rate / LANE_RATE), Math.ceil(events / LANE_COMMANDS));
    test(
      `lag: an event reaches a projection under ${rate} events a second (${label})`,
      Effect.gen(function* () {
        const runId = crypto.randomUUID().slice(0, 8);
        const n = Math.round(events / instances);
        yield* run(
          "steady",
          `steady ${rate}/s`,
          Array.from({ length: instances }, (_, i) => ({
            id: `${runId}-steady-${i}`,
            query: `n=${n}&rate=${rate / instances}`,
            n,
          })),
        );
      }),
      { timeout: (SECONDS + BUDGET_SECONDS + 60) * 1000, tags: [kind] },
    );
  }

  for (const n of BURSTS) {
    test(
      `lag: ${n} events imported at once reach a projection (${label})`,
      Effect.gen(function* () {
        const runId = crypto.randomUUID().slice(0, 8);
        yield* run("burst", `burst ${n}`, [
          { id: `${runId}-burst`, query: `mode=burst&n=${n}&version=1`, n },
        ]);
      }),
      { timeout: (BUDGET_SECONDS + 60) * 1000, tags: [kind] },
    );
  }
};
