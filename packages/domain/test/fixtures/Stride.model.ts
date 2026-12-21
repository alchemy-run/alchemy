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

export class Paced extends Domain.Event("Paced", {}) {}
export class Pace extends Domain.Command("Pace", {
  input: { id: Schema.String },
  events: [Paced],
  rejects: [],
}) {}

/**
 * A walker that steps one at a time. It comes to a thousand, a thousand steps in: further
 * than a search of a few commands goes, and nothing a rule that says it never does can rest on.
 */
export class Pacer extends Domain.Aggregate("Pacer", {
  id: Schema.String,
  state: Schema.Struct({ at: Schema.Int }),
  initial: { at: 0 },
  invariants: {
    /** Not so, and a search of a few commands does not say it. */
    NeverOnAThousand: (pacer) => pacer.at !== 1000,
  },
  commands: [Pace],
  keyOf: (cmd) => cmd.id,
  decide: { Pace: () => [Paced.make({})] },
  evolve: { Paced: (pacer) => ({ at: pacer.at + 1 }) },
}) {}

export class Paces extends Domain.Model("Paces", { aggregates: [Pacer] }) {}

export class PacesApi extends Domain.Api("PacesApi", {
  model: Paces,
  commands: ["Pace"],
  views: [],
  streams: [],
  queries: [],
}) {}

export class Strides extends Domain.Model("Strides", { aggregates: [Stride, Tag] }) {}

export class StridesApi extends Domain.Api("StridesApi", {
  model: Strides,
  commands: ["Step", "NameTag"],
  views: [],
  streams: [],
  queries: [],
}) {}
