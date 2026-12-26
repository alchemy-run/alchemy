import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

const Amount = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 2 }));

export class Added extends Domain.Event("Added", { amount: Schema.Int }) {}

export class Put extends Domain.Command("Put", {
  input: { id: Schema.String, amount: Amount },
  events: [Added],
}) {}

/** A jar: one or two are put in at a time. */
export class Jar extends Domain.Aggregate("Jar", {
  id: Schema.String,
  state: Schema.Struct({ held: Schema.Int }),
  initial: { held: 0 },
  commands: [Put],
  keyOf: (cmd) => cmd.id,
  decide: { Put: (_, command) => [new Added({ amount: command.amount })] },
  evolve: { Added: (jar, event) => ({ held: jar.held + event.amount }) },
}) {}

/** A label for everything put in a jar, written to a table outside the model. */
export class Labels extends Domain.Projection("Labels", {
  from: [Jar],
  key: Jar,
  on: [Added],
}) {}

export const LabelsLive = Labels.toLayer(
  Effect.succeed({ write: () => Effect.void, rewrite: () => Effect.void }),
);

/** Doubles what every label says was put in. */
export class Double extends Domain.Rewrite("Double", {
  of: Jar,
  events: { Added: (event) => new Added({ amount: event.amount * 2 }) },
}) {}

/**
 * No command puts in more than two, so no label says more: until the rewrite doubles what
 * was recorded, and the labels are of what is recorded now.
 */
export class Shelf extends Domain.Model("Shelf", {
  aggregates: [Jar],
  projections: [Labels],
  rewrites: [Double],
  invariants: {
    NoLabelSaysMoreThanTwo: (shelf) => shelf.Labels.every((label) => label.event.amount <= 2),
  },
}) {}

export class ShelfApi extends Domain.Api("ShelfApi", {
  model: Shelf,
  commands: ["Put"],
  views: [],
  streams: [],
  queries: [],
}) {}

/** The same jars and labels, with nothing that changes what was recorded. */
export class Still extends Domain.Model("Still", {
  aggregates: [Jar],
  projections: [Labels],
  invariants: {
    NoLabelSaysMoreThanTwo: (shelf) => shelf.Labels.every((label) => label.event.amount <= 2),
  },
}) {}

export class StillApi extends Domain.Api("StillApi", {
  model: Still,
  commands: ["Put"],
  views: [],
  streams: [],
  queries: [],
}) {}
