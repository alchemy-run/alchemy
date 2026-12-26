import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

export class Pulled extends Domain.Event("Pulled", {}) {}

export class Slacked extends Domain.Event("Slacked", {}) {}

export class Pull extends Domain.Command("Pull", {
  input: { id: Schema.String },
  events: [Pulled],
}) {}

export class Slack extends Domain.Command("Slack", {
  input: { id: Schema.String },
  events: [Slacked],
}) {}

export class Rope extends Domain.Aggregate("Rope", {
  id: Schema.String,
  state: Schema.Struct({ pulls: Schema.Int }),
  initial: { pulls: 0 },
  commands: [Pull, Slack],
  keyOf: (cmd) => cmd.id,
  decide: {
    Pull: () => [new Pulled({})],
    Slack: () => [new Slacked({})],
  },
  evolve: {
    Pulled: (rope) => ({ pulls: rope.pulls + 1 }),
    Slacked: (rope) => rope,
  },
}) {}

/**
 * A rope that must not be pulled three times once it started slack. The rule
 * reads what a rope recorded only after three pulls: until then, pulling then
 * slacking leaves what slacking then pulling does, and only the events tell
 * the two apart.
 */
export class Ropes extends Domain.Model("Ropes", {
  aggregates: [Rope],
  invariants: {
    AnEarlySlackIsNeverPulledTaut: (ropes) =>
      ropes.Rope.every((rope) => rope.state.pulls < 3 || rope.events[0]?._tag !== "Slacked"),
  },
}) {}

export class RopesApi extends Domain.Api("RopesApi", {
  model: Ropes,
  commands: ["Pull", "Slack"],
  views: [],
  streams: [],
  queries: [],
}) {}
