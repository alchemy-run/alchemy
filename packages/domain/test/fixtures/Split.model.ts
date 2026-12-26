import * as Domain from "@alchemy.run/domain";
import { Purse } from "./Kitty.model.ts";

/** A model whose aggregate is declared in another file, as a real one's are. */
export class Split extends Domain.Model("Split", {
  aggregates: [Purse],
  invariants: {
    PurseNeverOverdrawn: (m) =>
      m.Purse.every((each) => each.state._tag === "New" || each.state.held >= 0),
    /** False: a purse opened with two holds two. */
    NoPurseHoldsTwo: (m) =>
      m.Purse.every((each) => each.state._tag === "New" || each.state.held !== 2),
    /** Counted inside a `try`, which the native engine does not run. */
    CountedWithALoop: (m) => {
      try {
        return m.Purse.length >= 0;
      } catch {
        return false;
      }
    },
  },
}) {}

export class SplitApi extends Domain.Api("SplitApi", {
  model: Split,
  commands: ["OpenPurse", "FillPurse", "DrawPurse", "ClosePurse"],
  views: [],
  streams: [],
  queries: [],
}) {}
