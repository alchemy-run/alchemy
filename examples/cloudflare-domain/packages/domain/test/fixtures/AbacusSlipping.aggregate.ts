import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";
import * as AbacusRules from "./Abacus.rules.ts";
import { ACountFallsByOneAtMost as ACountNeverFalls } from "./Abacus.rules.ts";

// The same abacus with its transition changed where it is declared, under the
// lock the first was kept in.

export class Slipped extends Domain.Event("Slipped", { count: Schema.Int }) {}

export class SlipOne extends Domain.Command("SlipOne", {
  input: { abacusId: Schema.String },
  events: [Slipped],
}) {}

export class AbacusSlipping extends Domain.Aggregate("AbacusSlipping", {
  id: Schema.String,
  state: Schema.Struct({ count: Schema.Int }),
  initial: { count: 0 },
  invariants: { ACountIsNeverNegative: AbacusRules.ACountIsNeverNegative },
  transitions: { ACountNeverFalls },
  commands: [SlipOne],
  keyOf: (cmd) => cmd.abacusId,
  decide: { SlipOne: (abacus) => [Slipped.make({ count: abacus.count + 1 })] },
  evolve: { Slipped: (_abacus, event) => ({ count: event.count }) },
}) {}
