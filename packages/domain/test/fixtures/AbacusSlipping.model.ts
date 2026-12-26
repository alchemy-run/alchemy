import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";
import { ACountIsNeverNegative, ACountNeverFalls } from "./AbacusSlipping.rules.ts";

// The abacus of `Abacus.model.ts`, with its transition changed where it is
// declared: the name it is listed by reads as it did.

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
  transitions: { ACountNeverFalls },
  decide: { CountOne: (abacus) => [new Counted({ count: abacus.count + 1 })] },
  evolve: { Counted: (_abacus, event) => ({ count: event.count }) },
}) {}

export class AbacusSlipping extends Domain.Model("AbacusSlipping", { aggregates: [Abacus] }) {}

export class AbacusSlippingApi extends Domain.Api("AbacusSlippingApi", {
  model: AbacusSlipping,
  commands: ["CountOne"],
  views: [],
  streams: [],
  queries: [],
}) {}
