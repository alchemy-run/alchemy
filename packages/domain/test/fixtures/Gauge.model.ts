import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";
import * as HashMap from "effect/HashMap";
import * as Schema from "effect/Schema";

/** A code held to a pattern, which the solver is told nothing of. */
export const Serial = Schema.String.check(Schema.isPattern(/^G-[0-9]{4}$/));

export const Idle = Schema.Struct({ status: Schema.tag("Idle") });
export const Running = Schema.Struct({
  status: Schema.tag("Running"),
  reading: Schema.Int.pipe(Schema.withConstructorDefault(Effect.succeed(0))),
  steps: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1000 })),
});
const Named = Schema.Struct({
  status: Schema.tag("Named"),
  by: Schema.String.check(Schema.isPattern(/^[A-Z]/)),
});
export const GaugeState = Schema.Union([Idle, Running, Named]).pipe(Schema.toTaggedUnion("status"));

export class Started extends Domain.Event("Started", { steps: Running.fields.steps }) {}
export class Stepped extends Domain.Event("Stepped", {}) {}
export class NamedBy extends Domain.Event("NamedBy", { by: Schema.String }) {}
export class Start extends Domain.Command("Start", {
  input: { serial: Serial, steps: Running.fields.steps },
  events: [Started],
}) {}
export class Step extends Domain.Command("Step", {
  input: { serial: Serial },
  events: [Stepped],
}) {}
export class Name extends Domain.Command("Name", {
  input: { serial: Serial, by: Schema.String },
  events: [NamedBy],
}) {}

/** A gauge whose states are made by their schemas, which fill in what is left out. */
export class Gauge extends Domain.Aggregate("Gauge", {
  id: Serial,
  state: GaugeState,
  initial: Idle.make({}),
  commands: [Start, Step],
  keyOf: (command) => command.serial,
  invariants: {
    NeverPastAThousand: (gauge) => gauge.status !== "Running" || gauge.steps <= 1000,
  },
  transitions: {
    AStartedGaugeReadsNothing: ({ after, events }) =>
      !GaugeState.guards.Running(after) ||
      !events.some((event) => event._tag === "Started") ||
      after.reading === 0,
  },
  decide: {
    Start: (gauge, { steps }) => (gauge.status === "Idle" ? [new Started({ steps })] : []),
    Step: (gauge) => (gauge.status === "Running" && gauge.steps < 1000 ? [new Stepped({})] : []),
  },
  evolve: {
    Started: (_, { steps }) => Running.make({ steps }),
    Stepped: (gauge) =>
      GaugeState.matchOrElse(
        gauge,
        { Running: (held) => Running.make({ reading: held.reading, steps: held.steps + 1 }) },
        (other) => other,
      ),
  },
}) {}

/** One with a rule that asks a guard over a pattern: false of a name in lower case. */
export class Plate extends Domain.Aggregate("Plate", {
  id: Schema.String,
  state: GaugeState,
  initial: Idle.make({}),
  commands: [Name],
  keyOf: (command) => command.serial,
  invariants: {
    IsWellNamed: (plate) => plate.status !== "Named" || GaugeState.guards.Named(plate),
  },
  decide: { Name: (_, { by }) => [new NamedBy({ by })] },
  evolve: { NamedBy: (_, { by }) => ({ status: "Named" as const, by }) },
}) {}

export class Packed extends Domain.Event("Packed", { item: Schema.String, count: Schema.Int }) {}
export class NoItem extends Domain.Rejection("NoItem", {}) {}
export class Pack extends Domain.Command("Pack", {
  input: { satchelId: Schema.String, item: Schema.String, count: Schema.Int },
  events: [Packed],
  rejects: [NoItem],
}) {}

/** One that starts with something the library makes. */
export class Satchel extends Domain.Aggregate("Satchel", {
  id: Schema.String,
  state: Schema.Struct({ items: Schema.HashMap(Schema.String, Schema.Int) }),
  initial: { items: HashMap.empty<string, number>() },
  commands: [Pack],
  keyOf: (command) => command.satchelId,
  invariants: { NothingUnnamed: (satchel) => !HashMap.has(satchel.items, "") },
  decide: {
    Pack: (_, { item, count }) => (item === "" ? new NoItem({}) : [new Packed({ item, count })]),
  },
  evolve: { Packed: ({ items }, { item, count }) => ({ items: HashMap.set(items, item, count) }) },
}) {}
