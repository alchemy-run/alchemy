import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";
import { Coffer } from "./Coffer.aggregate.ts";
import { BringForward, DeleteCoffer, DropDeposits, ForgetOwner } from "./Coffer.history.ts";

/**
 * Coffers nothing is built from: no view and no projection reads what they
 * recorded, so a search runs what rewrites and rolls them up. Its rewrite
 * changes only an owner, and its roll-up carries the whole state.
 */
export class Strongroom extends Domain.Model("Strongroom", {
  aggregates: [Coffer],
  rewrites: [ForgetOwner, DeleteCoffer],
  compactions: [BringForward],
}) {}

export const BringForwardLive = BringForward.toLayer(
  Effect.succeed(Effect.fn(function* (_batch: Domain.Compaction.Batch<typeof Coffer>) {})),
);

/** The same, with a rewrite that takes away the deposits a withdrawal drew on. */
export class Burgled extends Domain.Model("Burgled", {
  aggregates: [Coffer],
  rewrites: [DropDeposits],
}) {}

export class StrongroomApi extends Domain.Api("StrongroomApi", {
  model: Strongroom,
  commands: ["Open", "Deposit", "Withdraw"],
  views: [],
  streams: [],
  queries: [],
}) {}

export class BurgledApi extends Domain.Api("BurgledApi", {
  model: Burgled,
  commands: ["Open", "Deposit", "Withdraw"],
  views: [],
  streams: [],
  queries: [],
}) {}
