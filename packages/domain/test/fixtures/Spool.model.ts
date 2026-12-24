import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";
import * as SpoolRules from "./Spool.rules.ts";
import { OneTurn as NeverUnwound } from "./Spool.rules.ts";

// Two spools whose rule is `OneTurn` of `Spool.rules.ts`, which two turns break: one
// imports it under the name of the rule beside it, `NeverUnwound`, which winding keeps,
// and one reads it through the file as a namespace.

export class Wound extends Domain.Event("Wound", { turns: Schema.Int }) {}

export class Wind extends Domain.Command("Wind", {
  input: { id: Schema.String },
  events: [Wound],
}) {}

export class Renamed extends Domain.Aggregate("Renamed", {
  id: Schema.String,
  state: Schema.Struct({ turns: Schema.Int }),
  initial: { turns: 0 },
  commands: [Wind],
  keyOf: (cmd) => cmd.id,
  invariants: { NeverUnwound },
  decide: { Wind: (spool) => [new Wound({ turns: spool.turns + 1 })] },
  evolve: { Wound: (_spool, event) => ({ turns: event.turns }) },
}) {}

export class Renaming extends Domain.Model("Renaming", { aggregates: [Renamed] }) {}

export class RenamingApi extends Domain.Api("RenamingApi", {
  model: Renaming,
  commands: ["Wind"],
  views: [],
  streams: [],
  queries: [],
}) {}

export class WindAll extends Domain.Command("WindAll", {
  input: { id: Schema.String },
  events: [Wound],
}) {}

export class Spaced extends Domain.Aggregate("Spaced", {
  id: Schema.String,
  state: Schema.Struct({ turns: Schema.Int }),
  initial: { turns: 0 },
  commands: [WindAll],
  keyOf: (cmd) => cmd.id,
  invariants: { OneTurn: SpoolRules.OneTurn },
  decide: { WindAll: (spool) => [new Wound({ turns: spool.turns + 1 })] },
  evolve: { Wound: (_spool, event) => ({ turns: event.turns }) },
}) {}

export class Spacing extends Domain.Model("Spacing", { aggregates: [Spaced] }) {}

export class SpacingApi extends Domain.Api("SpacingApi", {
  model: Spacing,
  commands: ["WindAll"],
  views: [],
  streams: [],
  queries: [],
}) {}
