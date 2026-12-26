import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";
// One list, asked everything a rule can ask of one: by its methods, by a loop, by a place.

const Price = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 9 }));
const Line = Schema.Struct({ key: Schema.String, price: Price });
export class Put extends Domain.Event("Put", { key: Schema.String, price: Price }) {}
export class Fronted extends Domain.Event("Fronted", { key: Schema.String, price: Price }) {}
export class Dropped extends Domain.Event("Dropped", { key: Schema.String }) {}
export class Turned extends Domain.Event("Turned", {}) {}
const at = { id: Schema.String };
export class DoPut extends Domain.Command("DoPut", {
  input: { ...at, key: Schema.String, price: Price },
  events: [Put],
}) {}
export class DoFront extends Domain.Command("DoFront", {
  input: { ...at, key: Schema.String, price: Price },
  events: [Fronted],
}) {}
export class DoDrop extends Domain.Command("DoDrop", {
  input: { ...at, key: Schema.String },
  events: [Dropped],
}) {}
export class DoTurn extends Domain.Command("DoTurn", { input: at, events: [Turned] }) {}
export class Pile extends Domain.Aggregate("Pile", {
  id: Schema.String,
  state: Schema.Struct({ lines: Schema.Array(Line) }),
  initial: { lines: [] },
  invariants: {
    // Each of these is so.
    IsSumNotNegative: (p) => p.lines.reduce((s, l) => s + l.price, 0) >= 0,
    IsAtMostNineEach: (p) => p.lines.reduce((s, l) => s + l.price, 0) <= p.lines.length * 9,
    IsLoopIsReduce: (p) => {
      let sum = 0;
      for (const l of p.lines) sum += l.price;
      return sum === p.lines.reduce((s, l) => s + l.price, 0);
    },
    IsLoopFindsWhatSomeDoes: (p) => {
      let any = false;
      for (const l of p.lines) if (l.price > 3) any = true;
      return any === p.lines.some((l) => l.price > 3);
    },
    IsLoopReturns: (p) => {
      for (const l of p.lines) if (l.price > 9) return false;
      return true;
    },
    IsSplitCounts: (p) =>
      p.lines.filter((l) => l.price > 3).length + p.lines.filter((l) => l.price <= 3).length ===
      p.lines.length,
    IsFindIsSome: (p) =>
      (p.lines.find((l) => l.price === 4) !== undefined) === p.lines.some((l) => l.price === 4),
    IsMapKeepsLength: (p) => p.lines.map((l) => l.price + 1).length === p.lines.length,
    IsLastIsOne: (p) => p.lines.length === 0 || p.lines.at(-1)!.price >= 0,
    IsPushedAll: (p) => {
      const kept: Array<number> = [];
      for (const l of p.lines) if (l.price > 2) kept.push(l.price);
      return kept.length === p.lines.filter((l) => l.price > 2).length && kept.every((n) => n > 2);
    },
    // And none of these, though each is near to one that is.
    IsNotAddedOnce: (p) =>
      [...p.lines.filter((l) => l.price > 3), ...p.lines].length === p.lines.length,
    IsNotSummedOnce: (p) =>
      [...p.lines, ...p.lines].reduce((s, l) => s + l.price, 0) ===
      p.lines.reduce((s, l) => s + l.price, 0),
    IsNotTheOneFound: (p) =>
      p.lines.find((l) => l.price > 3)?.key === p.lines.find((l) => l.price > 2)?.key,
    IsNotNeverTwo: (p) => p.lines.length < 2,
    IsNotNoKeyTwice: (p) =>
      p.lines.every((l) => p.lines.filter((o) => o.key === l.key).length === 1),
    IsNotSumBelowTen: (p) => p.lines.reduce((s, l) => s + l.price, 0) < 10,
    IsNotFirstIsFound: (p) => {
      const back: Array<number> = [];
      for (const l of p.lines) back.unshift(l.price);
      return back.length === 0 || back[0] === p.lines[0]!.price;
    },
    IsNotBackFindsTheSame: (p) => {
      const back: Array<{ key: string; price: number }> = [];
      for (const l of p.lines) back.unshift(l);
      return back.find((l) => l.price > 0)?.key === p.lines.find((l) => l.price > 0)?.key;
    },
    IsNotRunningTotalReturns: (p) => {
      let sum = 0;
      for (const l of p.lines) {
        sum += l.price;
        if (sum > 9) return false;
      }
      return true;
    },
    IsNotNestedSums: (p) =>
      p.lines.reduce((s, l) => s + p.lines.reduce((t, o) => t + o.price, 0), 0) ===
      p.lines.reduce((s, l) => s + l.price, 0),
    IsNotToggles: (p) => {
      let odd = false;
      for (const l of p.lines) odd = !odd;
      return !odd;
    },
    IsNotLastSaid: (p) => {
      let high = false;
      for (const l of p.lines) high = l.price > 4;
      return high === p.lines.some((l) => l.price > 4);
    },
    IsNotFirstIsLast: (p) => p.lines.length === 0 || p.lines[0]!.price === p.lines.at(-1)!.price,
    IsNotOneOfEach: (p) => {
      let seen = 0;
      for (const l of p.lines) {
        if (seen === 0) seen += 1;
        else seen += 2;
      }
      return seen === p.lines.length;
    },
  },
  commands: [DoPut, DoFront, DoDrop, DoTurn],
  keyOf: (cmd) => cmd.id,
  decide: {
    DoPut: (_, c) => [new Put({ key: c.key, price: c.price })],
    DoFront: (_, c) => [new Fronted({ key: c.key, price: c.price })],
    DoDrop: (_, c) => [new Dropped({ key: c.key })],
    DoTurn: () => [new Turned({})],
  },
  evolve: {
    Put: (p, e) => ({ lines: [...p.lines, { key: e.key, price: e.price }] }),
    Fronted: (p, e) => ({ lines: [{ key: e.key, price: e.price }, ...p.lines] }),
    Dropped: (p, e) => ({ lines: p.lines.filter((l) => l.key !== e.key) }),
    Turned: (p) => ({ lines: p.lines.map((l) => ({ ...l, price: 9 - l.price })) }),
  },
}) {}
export class Piles extends Domain.Model("Piles", { aggregates: [Pile] }) {}
export class PilesApi extends Domain.Api("PilesApi", {
  model: Piles,
  commands: ["DoPut", "DoFront", "DoDrop", "DoTurn"],
  views: [],
  streams: [],
  queries: [],
}) {}
