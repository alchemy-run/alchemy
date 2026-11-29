import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";
import * as AbacusRules from "./Abacus.rules.ts";
import { ACountNeverFalls } from "./Abacus.rules.ts";

// The same abacus with its invariant saying less where it is declared, under
// the lock the first was kept in.

export class Loosed extends Domain.Event("Loosed", { count: Schema.Int }) {}

export class LooseOne extends Domain.Command("LooseOne", {
  input: { abacusId: Schema.String },
  events: [Loosed],
}) {}

export class AbacusLoosened extends Domain.Aggregate("AbacusLoosened", {
  id: Schema.String,
  state: Schema.Struct({ count: Schema.Int }),
  initial: { count: 0 },
  invariants: { ACountIsNeverNegative: AbacusRules.ACountIsNeverBelowMinusOne },
  transitions: { ACountNeverFalls },
  commands: [LooseOne],
  keyOf: (cmd) => cmd.abacusId,
  decide: { LooseOne: (abacus) => [Loosed.make({ count: abacus.count + 1 })] },
  evolve: { Loosed: (_abacus, event) => ({ count: event.count }) },
}) {}
