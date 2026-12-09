import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

export class Stepped extends Domain.Event("Stepped", {}) {}
export class Step extends Domain.Command("Step", {
  input: { id: Schema.String },
  events: [Stepped],
  rejects: [],
}) {}

/**
 * A walker that steps two at a time from nothing, so it is only ever on an even number.
 * Its rule is true of every number it comes to, and is not one a step keeps by itself: from
 * three, which it never stands on, a step comes to five.
 */
export class Stride extends Domain.Aggregate("Stride", {
  id: Schema.String,
  state: Schema.Struct({ at: Schema.Int }),
  initial: { at: 0 },
  invariants: {
    NeverOnFive: (stride) => stride.at !== 5,
    /** Kept by every step, from any number. */
    NeverBehind: (stride) => stride.at >= 0,
  },
  commands: [Step],
  keyOf: (cmd) => cmd.id,
  decide: { Step: () => [Stepped.make({})] },
  evolve: { Stepped: (stride) => ({ at: stride.at + 2 }) },
}) {}

export class Named extends Domain.Event("Named", { name: Schema.String }) {}
export class NameTag extends Domain.Command("NameTag", {
  input: { id: Schema.String, name: Schema.String },
  events: [Named],
  rejects: [],
}) {}

/** A tag whose handler writes a text out of another: a search runs it, and a proof does not. */
export class Tag extends Domain.Aggregate("Tag", {
  id: Schema.String,
  state: Schema.Struct({ name: Schema.String }),
  initial: { name: "" },
  invariants: { NeverLong: (tag) => tag.name.length < 40 },
  commands: [NameTag],
  keyOf: (cmd) => cmd.id,
  decide: { NameTag: (_tag, cmd) => [Named.make({ name: `${cmd.name}.` })] },
  evolve: { Named: (_tag, event) => ({ name: event.name }) },
}) {}

export class Strides extends Domain.Model("Strides", { aggregates: [Stride, Tag] }) {}

export class StridesApi extends Domain.Api("StridesApi", {
  model: Strides,
  commands: ["Step", "NameTag"],
  views: [],
  streams: [],
  queries: [],
}) {}
