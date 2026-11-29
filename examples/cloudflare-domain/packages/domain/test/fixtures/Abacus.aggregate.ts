import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";
import * as AbacusRules from "./Abacus.rules.ts";
import { ACountNeverFalls } from "./Abacus.rules.ts";

// An abacus whose rules are in a file of their own: one listed by name, one
// read through the file as a namespace. Its lock holds each rule's text.

export class Counted extends Domain.Event("Counted", { count: Schema.Int }) {}

export class CountOne extends Domain.Command("CountOne", {
  input: { abacusId: Schema.String },
  events: [Counted],
}) {}

export class Abacus extends Domain.Aggregate("Abacus", {
  id: Schema.String,
  state: Schema.Struct({ count: Schema.Int }),
  initial: { count: 0 },
  invariants: { ACountIsNeverNegative: AbacusRules.ACountIsNeverNegative },
  transitions: { ACountNeverFalls: ACountNeverFalls },
  commands: [CountOne],
  keyOf: (cmd) => cmd.abacusId,
  decide: { CountOne: (abacus) => [Counted.make({ count: abacus.count + 1 })] },
  evolve: { Counted: (_abacus, event) => ({ count: event.count }) },
}) {}
