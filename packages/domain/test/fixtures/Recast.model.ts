import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

const Amount = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 2 }));
const total = (amounts: ReadonlyArray<number>) => amounts.reduce((sum, amount) => sum + amount, 0);

export class Poured extends Domain.Event("Poured", { amount: Amount }) {}
export class Spilt extends Domain.Event("Spilt", { amount: Amount }) {}

export class Pour extends Domain.Command("Pour", {
  input: { id: Schema.String, amount: Amount },
  events: [Poured],
}) {}

/** A cup: one or two are poured in at a time, and nothing a caller sends spills it. */
export class Cup extends Domain.Aggregate("Cup", {
  id: Schema.String,
  state: Schema.Struct({ held: Schema.Int }),
  initial: { held: 0 },
  commands: [Pour],
  events: [Spilt],
  keyOf: (cmd) => cmd.id,
  decide: { Pour: (_, command) => [new Poured({ amount: command.amount })] },
  evolve: {
    Poured: (cup, event) => ({ held: cup.held + event.amount }),
    Spilt: (cup, event) => ({ held: cup.held - event.amount }),
  },
}) {}

/** Says of everything poured that it was spilt. */
export class Recast extends Domain.Rewrite("Recast", {
  of: Cup,
  events: { Poured: (event) => new Spilt({ amount: event.amount }) },
}) {}

/**
 * What was poured is at least one for each thing recorded: every command pours. The
 * rewrite makes a pouring a spill, which is still recorded and no longer poured.
 */
export class Tray extends Domain.Model("Tray", {
  aggregates: [Cup],
  rewrites: [Recast],
  invariants: {
    PouredIsAtLeastOneEach: (m) =>
      total(
        m.Cup.flatMap((each) =>
          each.events.flatMap((event) => (event._tag === "Poured" ? [event.amount] : [])),
        ),
      ) >=
      total(
        m.Cup.flatMap((each) =>
          each.events.flatMap((event) =>
            event._tag === "Poured" || event._tag === "Spilt" ? [1] : [],
          ),
        ),
      ),
  },
}) {}

export class TrayApi extends Domain.Api("TrayApi", {
  model: Tray,
  commands: ["Pour"],
  views: [],
  streams: [],
  queries: [],
}) {}
