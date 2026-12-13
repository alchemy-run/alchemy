import * as Native from "@alchemy.run/domain/Native";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import {
  DoubleStake,
  DrainTank,
  FillTab,
  Gauge,
  Gauges,
  GaugesApi,
  Notch,
  Numbers,
  NumbersApi,
  PourTank,
  SetGauge,
  SetNotch,
  SetValve,
  Smudge,
  Stake,
  Sums,
  SumsApi,
  Tab,
  Tank,
  TurnWheel,
  Valve,
  Wheel,
  worked,
} from "./fixtures/Numbers.model.ts";

// The engine runs a model's code itself, so a number has to be to it what it is to
// JavaScript. Each test here asks the real code first, then the engine, and holds the two
// to the same answer.

const source = new URL("./fixtures/Numbers.model.ts", import.meta.url);

interface Definition {
  readonly initial: unknown;
  readonly decide: Record<string, (state: unknown, command: unknown) => unknown>;
  readonly evolve: Record<string, (state: unknown, event: unknown) => unknown>;
  readonly invariants: Record<string, (state: unknown) => boolean>;
}
const definitionOf = (aggregate: unknown): Definition =>
  (aggregate as { readonly definition: Definition }).definition;

/** The state the real code comes to, of commands sent one after another. */
const play = (aggregate: unknown, commands: ReadonlyArray<{ readonly _tag: string }>): unknown => {
  const { initial, decide, evolve } = definitionOf(aggregate);
  let state = initial;
  for (const command of commands) {
    const made = decide[command._tag]!(state, command);
    if (Array.isArray(made)) {
      for (const event of made as ReadonlyArray<{ readonly _tag: string }>) {
        state = evolve[event._tag]!(state, event);
      }
    }
  }
  return state;
};

/** Whether a rule holds of what the real code comes to. */
const holds = (
  aggregate: unknown,
  rule: string,
  commands: ReadonlyArray<{ readonly _tag: string }>,
) => definitionOf(aggregate).invariants[rule]!(play(aggregate, commands));

const standings = (report: Native.Report) =>
  Object.fromEntries(report.rules.map((rule) => [rule.name, rule.standing]));
const traceOf = (report: Native.Report, name: string) =>
  (report.rules.find((rule) => rule.name === name)?.trace ?? []).map((step) => step.trim());

it.effect(
  "arithmetic, comparison, text and Math are what JavaScript makes of them",
  () =>
    Effect.gen(function* () {
      // The real code: every rule of a filled tab is true, and every rule of a smudge false.
      const filled = play(Tab, [new FillTab({ tabId: "t" })]);
      const truths = Object.keys(definitionOf(Tab).invariants);
      const falsehoods = Object.keys(definitionOf(Smudge).invariants);
      expect(truths.length).toBeGreaterThan(60);
      for (const name of truths)
        expect(definitionOf(Tab).invariants[name]!(filled), name).toBe(true);
      for (const name of falsehoods) {
        expect(definitionOf(Smudge).invariants[name]!(filled), name).toBe(false);
      }
      // The engine, searching and proving: the same of each.
      for (const proofs of [false, true]) {
        const report = yield* Native.check(Numbers, { source, apis: [NumbersApi], proofs });
        expect(report.unread ?? []).toEqual([]);
        const found = standings(report);
        expect(
          truths.filter((name) => !["checked", "proved"].includes(found[`Tab.${name}`]!)),
          "true of JavaScript, and not of the engine",
        ).toEqual([]);
        expect(
          falsehoods.filter((name) => found[`Smudge.${name}`] !== "broken"),
          "false of JavaScript, and not of the engine",
        ).toEqual([]);
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  120_000,
);

it.effect(
  "a number a schema lets through that is no number, or not whole, is tried and never proved away",
  () =>
    Effect.gen(function* () {
      // The real code first: each of these breaks its rule.
      expect(
        holds(Gauge, "IsNeverBelowZero", [new SetGauge({ gaugeId: "g", level: Number.NaN })]),
      ).toBe(false);
      expect(
        holds(Tank, "HoldsNoLessThanNothing", [
          new PourTank({ tankId: "t", amount: Number.POSITIVE_INFINITY }),
          new DrainTank({ tankId: "t", amount: Number.POSITIVE_INFINITY }),
        ]),
      ).toBe(false);
      expect(holds(Stake, "IsNeverOne", [new DoubleStake({ stakeId: "s" })])).toBe(false);
      expect(holds(Notch, "IsZeroOrAtLeastOne", [new SetNotch({ notchId: "n", level: 0.5 })])).toBe(
        false,
      );
      expect(
        holds(Wheel, "ARemainderIsNeverBelowZero", [new TurnWheel({ wheelId: "w", by: -10 })]),
      ).toBe(false);
      // A schema that says a number is finite refuses the same.
      expect(() => new SetValve({ valveId: "v", level: Number.NaN })).toThrow();
      expect(holds(Valve, "IsNeverBelowZero", [new SetValve({ valveId: "v", level: 3 })])).toBe(
        true,
      );

      for (const proofs of [true, false]) {
        const report = yield* Native.check(Gauges, { source, apis: [GaugesApi], proofs });
        expect(report.unread ?? []).toEqual([]);
        expect(standings(report)).toEqual({
          // `NaN < 0` is false, so a guard written for numbers lets it by.
          "Gauge.IsNeverBelowZero": "broken",
          // The same guard over a number its schemas hold to be finite is proved.
          "Valve.IsNeverBelowZero": proofs ? "proved" : "checked",
          // Infinity less infinity is no number.
          "Tank.HoldsNoLessThanNothing": "broken",
          "Stake.IsNeverOne": "broken",
          "Notch.IsZeroOrAtLeastOne": "broken",
          "Notch.IsNeverPastTen": proofs ? "proved" : "checked",
          "Wheel.ARemainderIsNeverBelowZero": "broken",
          // Proved beside a rule of what is left of a division, which a proof follows.
          "Wheel.IsWithinTen": proofs ? "proved" : "checked",
        });
        expect(traceOf(report, "Gauge.IsNeverBelowZero")).toEqual([
          'SetGauge {"_tag":"SetGauge","gaugeId":"gauge-1","level":NaN}',
        ]);
        expect(traceOf(report, "Tank.HoldsNoLessThanNothing")).toEqual([
          'PourTank {"_tag":"PourTank","amount":Infinity,"tankId":"tank-1"}',
          'DrainTank {"_tag":"DrainTank","amount":Infinity,"tankId":"tank-1"}',
        ]);
        expect(traceOf(report, "Notch.IsZeroOrAtLeastOne")).toEqual([
          'SetNotch {"_tag":"SetNotch","level":0.5,"notchId":"notch-1"}',
        ]);
        expect(traceOf(report, "Wheel.ARemainderIsNeverBelowZero")).toEqual([
          'TurnWheel {"_tag":"TurnWheel","by":-10,"wheelId":"wheel-1"}',
        ]);
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  120_000,
);

/** The same numbers every run: a generator seeded with one number. */
const seeded = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

/** Numbers worth working sums out of: the edges, and any sixty-four bits at all. */
const numbers = (): ReadonlyArray<number> => {
  const edges = [
    0,
    1,
    -1,
    0.5,
    -0.5,
    1.5,
    -1.5,
    2.5,
    -2.5,
    0.1,
    0.2,
    0.3,
    0.49999999999999994,
    -0.49999999999999994,
    3,
    7,
    -7,
    10,
    100,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    Number.MAX_VALUE,
    -Number.MAX_VALUE,
    Number.MIN_VALUE,
    -Number.MIN_VALUE,
    Number.EPSILON,
    Number.MAX_SAFE_INTEGER,
    Number.MIN_SAFE_INTEGER,
    2 ** 52,
    2 ** 52 + 1,
    2 ** 53,
    2 ** 53 + 2,
    -(2 ** 53),
    2 ** 31,
    2 ** 32,
    // Where the way a number is written turns: twenty-one digits, and six noughts.
    1e20,
    1e21,
    1e22,
    123456789012345680000,
    1234567890123456800000,
    1e-5,
    1e-6,
    1e-7,
    1.5e-6,
    1.5e-7,
    0.000001234,
    123456.789,
    1e300,
    1e-300,
  ];
  const next = seeded(4199);
  const bits = new DataView(new ArrayBuffer(8));
  const any = Array.from({ length: 120 }, () => {
    bits.setUint32(0, (next() * 4294967296) >>> 0);
    bits.setUint32(4, (next() * 4294967296) >>> 0);
    return bits.getFloat64(0);
  });
  // Numbers a model is likelier to hold: whole ones, and ones with a few places.
  const plain = Array.from({ length: 60 }, () => {
    const whole = Math.round((next() - 0.5) * 2_000_000);
    return next() < 0.5 ? whole : whole / 10 ** Math.floor(next() * 6);
  });
  return [...edges, ...any, ...plain];
};

it.effect(
  "sums of any two numbers come out as JavaScript works them out",
  () =>
    Effect.gen(function* () {
      const all = numbers();
      const next = seeded(7);
      // Every edge against every edge would be thousands: each number is paired with a few.
      const sums = all.flatMap((a, at) =>
        [all[(at * 7 + 3) % all.length]!, all[Math.floor(next() * all.length)]!, a].map((b) => ({
          a,
          b,
          said: worked(a, b),
        })),
      );
      expect(sums.length).toBeGreaterThan(600);
      const report = yield* Native.check(Sums, {
        source,
        apis: [SumsApi],
        values: { sum: sums, sumId: ["s"] },
        proofs: false,
      });
      expect(report.unread ?? []).toEqual([]);
      expect(traceOf(report, "Sum.NothingIsWorkedOutWrong")).toEqual([]);
      expect(standings(report)).toEqual({
        ASumIsWorked: "reached",
        "Sum.NothingIsWorkedOutWrong": "checked",
      });
      // And it is worked out, not let by: one sum said wrongly is found.
      const wrong = {
        a: 0.1,
        b: 0.2,
        said: worked(0.1, 0.2).replace("0.30000000000000004", "0.3"),
      };
      const found = yield* Native.check(Sums, {
        source,
        apis: [SumsApi],
        values: { sum: [sums[0]!, wrong], sumId: ["s"] },
        proofs: false,
      });
      expect(standings(found)["Sum.NothingIsWorkedOutWrong"]).toBe("broken");
      expect(traceOf(found, "Sum.NothingIsWorkedOutWrong").join(" ")).toContain('"a":0.1,"b":0.2');
    }).pipe(Effect.provide(NodeServices.layer)),
  120_000,
);

it.effect(
  "the day a time falls on is the day JavaScript says it is, at the edges of the calendar",
  () =>
    Effect.gen(function* () {
      const { Calendar, CalendarApi, days } = yield* Effect.promise(
        () => import("./fixtures/Calendar.days.ts"),
      );
      // JavaScript first: each day listed is the day that many days after the first of 2026,
      // at its first moment and at its last.
      const start = Date.parse("2026-01-01T00:00:00Z");
      for (const [after, day] of days) {
        expect(new Date(start + after * 86_400_000).toISOString().slice(0, 10)).toBe(day);
        expect(new Date(start + (after + 1) * 86_400_000 - 1).toISOString().slice(0, 10)).toBe(day);
      }
      // The engine, with the clock at each: a page turned then holds that day. The last
      // moment of a day is still that day, and the next is not.
      for (const within of ["0 millis", "86399999 millis"] as const) {
        const report = yield* Native.check(Calendar, {
          source: new URL("./fixtures/Calendar.days.ts", import.meta.url),
          apis: [CalendarApi],
          depth: 1,
          scope: {
            ids: ["a"],
            times: days.map(
              ([after]) =>
                `${after * 86_400_000 + (within === "0 millis" ? 0 : 86_399_999)} millis`,
            ) as never,
          },
        });
        expect(report.unread ?? []).toEqual([]);
        expect(report.rules.map((rule) => [rule.name, rule.standing])).toEqual(
          days.map(([, day]) => [`Turns${day.replaceAll("-", "")}`, "reached"]),
        );
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  120_000,
);
