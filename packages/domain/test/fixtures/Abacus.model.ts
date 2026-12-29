import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";
import { ACountIsNeverNegative, ACountNeverFalls } from "./Abacus.rules.ts";

// An abacus whose rules are in a file of their own, each listed by name: the
// shorthand `{ ACountIsNeverNegative }`, and `ACountNeverFalls: ACountNeverFalls`.

export class Counted extends Domain.Event("Counted", { count: Schema.Int }) {}

export class CountOne extends Domain.Command("CountOne", {
  input: { id: Schema.String },
  events: [Counted],
}) {}

export class Abacus extends Domain.Aggregate("Abacus", {
  id: Schema.String,
  state: Schema.Struct({ count: Schema.Int }),
  initial: { count: 0 },
  commands: [CountOne],
  keyOf: (cmd) => cmd.id,
  invariants: { ACountIsNeverNegative },
  transitions: { ACountNeverFalls: ACountNeverFalls },
  decide: { CountOne: (abacus) => [new Counted({ count: abacus.count + 1 })] },
  evolve: { Counted: (_abacus, event) => ({ count: event.count }) },
}) {}

export class Abaci extends Domain.Model("Abaci", { aggregates: [Abacus] }) {}

export class AbaciApi extends Domain.Api("AbaciApi", {
  model: Abaci,
  commands: ["CountOne"],
  views: [],
  streams: [],
  queries: [],
}) {}
