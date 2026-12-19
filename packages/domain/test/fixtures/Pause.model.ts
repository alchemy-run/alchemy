import * as Domain from "@alchemy.run/domain";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

const day = 86_400_000;

export class HoldPlaced extends Domain.Event("HoldPlaced", { expiresAt: Schema.Int }) {}
export class HoldPaused extends Domain.Event("HoldPaused", {}) {}
export class HoldResumed extends Domain.Event("HoldResumed", { expiresAt: Schema.Int }) {}
export class HoldExpired extends Domain.Event("HoldExpired", {}) {}

export class PlaceHold extends Domain.Command("PlaceHold", {
  input: { id: Schema.String },
  events: [HoldPlaced],
}) {}
export class PauseHold extends Domain.Command("PauseHold", {
  input: { id: Schema.String },
  events: [HoldPaused],
}) {}
export class ResumeHold extends Domain.Command("ResumeHold", {
  input: { id: Schema.String },
  events: [HoldResumed],
}) {}
/** A paused hold does not expire: the command runs and records nothing. */
export class ExpireHold extends Domain.Command("ExpireHold", {
  input: { id: Schema.String },
  events: [HoldExpired],
}) {}

/**
 * A hold that expires a day after it is placed, and can be paused and resumed. A paused
 * hold ignores its expiry, so an expiry that lands during a pause is spent.
 */
export class Hold extends Domain.Aggregate("Hold", {
  id: Schema.String,
  state: Schema.Union([
    Schema.TaggedStruct("None", {}),
    Schema.TaggedStruct("Held", {}),
    Schema.TaggedStruct("Paused", {}),
    Schema.TaggedStruct("Expired", {}),
  ]),
  initial: { _tag: "None" },
  commands: [PlaceHold, PauseHold, ResumeHold, ExpireHold],
  keyOf: (cmd) => cmd.id,
  decide: {
    PlaceHold: (hold, _, { now }) =>
      hold._tag === "None"
        ? [new HoldPlaced({ expiresAt: DateTime.toEpochMillis(now) + day })]
        : [],
    PauseHold: (hold) => (hold._tag === "Held" ? [new HoldPaused({})] : []),
    ResumeHold: (hold, _, { now }) =>
      hold._tag === "Paused"
        ? [new HoldResumed({ expiresAt: DateTime.toEpochMillis(now) + day })]
        : [],
    ExpireHold: (hold) => (hold._tag === "Held" ? [new HoldExpired({})] : []),
  },
  evolve: {
    HoldPlaced: () => ({ _tag: "Held" as const }),
    HoldPaused: () => ({ _tag: "Paused" as const }),
    HoldResumed: () => ({ _tag: "Held" as const }),
    HoldExpired: () => ({ _tag: "Expired" as const }),
  },
}) {}

/** Arms the expiry when a hold is placed. */
export class Expiry extends Domain.Policy("Expiry", { from: Hold, on: [HoldPlaced] }) {}
export const ExpiryLive = Expiry.toLayer(
  Effect.gen(function* () {
    const holds = yield* Hold;
    return Effect.fn(function* ({ source, event }) {
      yield* holds.schedule(new ExpireHold({ id: source.id }), {
        at: DateTime.makeUnsafe(event.expiresAt),
      });
    });
  }),
);

/** Arms the expiry again when a hold is resumed. */
export class Rearm extends Domain.Policy("Rearm", { from: Hold, on: [HoldResumed] }) {}
export const RearmLive = Rearm.toLayer(
  Effect.gen(function* () {
    const holds = yield* Hold;
    return Effect.fn(function* ({ source, event }) {
      yield* holds.schedule(new ExpireHold({ id: source.id }), {
        at: DateTime.makeUnsafe(event.expiresAt),
      });
    });
  }),
);

/** Arms an expiry on resume, but for some other hold. */
export class Misarm extends Domain.Policy("Misarm", { from: Hold, on: [HoldResumed] }) {}
export const MisarmLive = Misarm.toLayer(
  Effect.gen(function* () {
    const holds = yield* Hold;
    return Effect.fn(function* ({ source, event }) {
      yield* holds.schedule(new ExpireHold({ id: `${source.id}-other` }), {
        at: DateTime.makeUnsafe(event.expiresAt),
      });
    });
  }),
);

/**
 * The bug Explore (#2825) found in its docs example: a resume trusts the expiry armed
 * before the pause. An expiry that landed during the pause recorded nothing, so a resumed
 * hold has none left and stays held.
 */
export class Holds extends Domain.Model("Holds", {
  aggregates: [Hold],
  policies: [Expiry],
  eventually: {
    /** No hold is left held: one that is held expires. */
    NoHoldStaysHeld: (holds) => holds.Hold.every((hold) => hold.state._tag !== "Held"),
  },
}) {}

/** The same holds, where a resume arms the expiry again. */
export class Rearmed extends Domain.Model("Rearmed", {
  aggregates: [Hold],
  policies: [Expiry, Rearm],
  eventually: {
    /** No hold is left held: one that is held expires. */
    NoHoldStaysHeld: (holds) => holds.Hold.every((hold) => hold.state._tag !== "Held"),
  },
}) {}

/** The same holds, where a resume arms the expiry of another hold: this one stays held. */
export class Misarmed extends Domain.Model("Misarmed", {
  aggregates: [Hold],
  policies: [Expiry, Misarm],
  eventually: {
    /** No hold is left held: one that is held expires. */
    NoHoldStaysHeld: (holds) => holds.Hold.every((hold) => hold.state._tag !== "Held"),
  },
}) {}

const commands = ["PlaceHold", "PauseHold", "ResumeHold"] as const;

export class HoldsApi extends Domain.Api("HoldsApi", {
  model: Holds,
  commands,
  views: [],
  streams: [],
  queries: [],
}) {}

export class RearmedApi extends Domain.Api("RearmedApi", {
  model: Rearmed,
  commands,
  views: [],
  streams: [],
  queries: [],
}) {}

export class MisarmedApi extends Domain.Api("MisarmedApi", {
  model: Misarmed,
  commands,
  views: [],
  streams: [],
  queries: [],
}) {}
