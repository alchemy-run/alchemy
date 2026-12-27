import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

// Rules that cannot hold together. Taken as holding at once, they leave nothing a step could
// start from, and nothing is proved by that.

export class Rang extends Domain.Event("Rang", {}) {}
export class Ring extends Domain.Command("Ring", {
  input: { id: Schema.String },
  events: [Rang],
}) {}

export class Bell extends Domain.Aggregate("Bell", {
  id: Schema.String,
  state: Schema.Struct({ rings: Schema.Int }),
  initial: { rings: 0 },
  commands: [Ring],
  keyOf: (cmd) => cmd.id,
  decide: { Ring: () => [new Rang({})] },
  evolve: { Rang: (bell) => ({ rings: bell.rings + 1 }) },
}) {}

/** Each bell under a key of its own: it says it rang, and never anything else. */
export class Tower extends Domain.View("Tower", {
  from: [Bell],
  key: Schema.String,
  keyOf: { Rang: ({ source }) => source.id },
  state: Schema.Struct({
    says: Schema.Literals(["", "rang", "cracked"]),
    silent: Schema.Boolean,
  }),
  initial: { says: "", silent: false },
  evolve: { Rang: (tower) => ({ ...tower, says: "rang" as const }) },
}) {}

export class Contrary extends Domain.Model("Contrary", {
  aggregates: [Bell],
  views: [Tower],
  invariants: {
    EveryTowerIsCracked: (contrary) =>
      contrary.Tower.every((tower) => tower.state.says === "cracked"),
    NoTowerIsCracked: (contrary) => contrary.Tower.every((tower) => tower.state.says !== "cracked"),
    EveryTowerIsSilent: (contrary) => contrary.Tower.every((tower) => tower.state.silent),
  },
}) {}

export class ContraryApi extends Domain.Api("ContraryApi", {
  model: Contrary,
  commands: ["Ring"],
  views: [],
  streams: [],
  queries: [],
}) {}
