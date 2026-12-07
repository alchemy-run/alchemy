import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

export class Sorted extends Domain.Event("Sorted", { bins: Schema.Int }) {}

export class Sort extends Domain.Command("Sort", {
  input: { id: Schema.String, kind: Schema.String },
  events: [Sorted],
}) {}

/**
 * `kind` is one string, so at most one of the thirteen tests is true:
 * fourteen combinations of them can occur, of 8192, and `bins` is never
 * more than one.
 */
export class Bin extends Domain.Aggregate("Bin", {
  id: Schema.String,
  state: Schema.Struct({ bins: Schema.Int }),
  initial: { bins: 0 },
  invariants: { AtMostOne: (bin) => bin.bins >= 0 && bin.bins <= 1 },
  commands: [Sort],
  keyOf: (cmd) => cmd.id,
  decide: {
    Sort: (_, cmd) => [
      new Sorted({
        bins:
          (cmd.kind === "k1" ? 1 : 0) +
          (cmd.kind === "k2" ? 1 : 0) +
          (cmd.kind === "k3" ? 1 : 0) +
          (cmd.kind === "k4" ? 1 : 0) +
          (cmd.kind === "k5" ? 1 : 0) +
          (cmd.kind === "k6" ? 1 : 0) +
          (cmd.kind === "k7" ? 1 : 0) +
          (cmd.kind === "k8" ? 1 : 0) +
          (cmd.kind === "k9" ? 1 : 0) +
          (cmd.kind === "k10" ? 1 : 0) +
          (cmd.kind === "k11" ? 1 : 0) +
          (cmd.kind === "k12" ? 1 : 0) +
          (cmd.kind === "k13" ? 1 : 0),
      }),
    ],
  },
  evolve: { Sorted: (_bin, event) => ({ bins: event.bins }) },
}) {}

export class Bins extends Domain.Model("Bins", { aggregates: [Bin] }) {}

export class BinsApi extends Domain.Api("BinsApi", {
  model: Bins,
  commands: ["Sort"],
  views: [],
  streams: [],
  queries: [],
}) {}
