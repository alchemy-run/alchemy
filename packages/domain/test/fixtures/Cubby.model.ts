import * as Domain from "@alchemy.run/domain";
import * as Match from "effect/Match";
import * as Schema from "effect/Schema";

const Amount = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }));
const Held = Schema.Int.check(Schema.isBetween({ minimum: -1000, maximum: 1000 }));

export class Opened extends Domain.Event("Opened", {}) {}
export class Stored extends Domain.Event("Stored", { amount: Amount }) {}
export class Taken extends Domain.Event("Taken", { amount: Amount }) {}
export class Sealed extends Domain.Event("Sealed", {}) {}
export class NotOpen extends Domain.Rejection("NotOpen") {}
export class NotEnough extends Domain.Rejection("NotEnough") {}
export class Full extends Domain.Rejection("Full") {}

export class Open extends Domain.Command("Open", {
  input: { id: Schema.String },
  events: [Opened],
  rejects: [NotOpen],
}) {}
export class Store extends Domain.Command("Store", {
  input: { id: Schema.String, amount: Amount },
  events: [Stored],
  rejects: [NotOpen, Full],
}) {}
export class Take extends Domain.Command("Take", {
  input: { id: Schema.String, amount: Amount },
  events: [Taken],
  rejects: [NotOpen, NotEnough],
}) {}
export class Grab extends Domain.Command("Grab", {
  input: { id: Schema.String, amount: Amount },
  events: [Taken],
  rejects: [NotOpen],
}) {}
export class Seal extends Domain.Command("Seal", {
  input: { id: Schema.String },
  events: [Sealed],
  rejects: [NotOpen],
}) {}

const CubbyState = Schema.Union([
  Schema.TaggedStruct("New", {}),
  Schema.TaggedStruct("Open", { held: Held }),
  Schema.TaggedStruct("Sealed", { held: Held }),
]);
type CubbyState = typeof CubbyState.Type;

/** What a cubby holds, whatever state it is in: a matcher built once and used as a function. */
const held = Match.type<CubbyState>().pipe(
  Match.tag("New", () => 0),
  Match.tag("Open", "Sealed", (cubby) => cubby.held),
  Match.exhaustive,
);

const commands = {
  Open: (cubby: CubbyState) =>
    Match.value(cubby).pipe(
      Match.tag("New", () => [new Opened({})]),
      Match.orElse(() => new NotOpen()),
    ),
  Store: (cubby: CubbyState, cmd: { readonly amount: number }) =>
    Match.valueTags(cubby, {
      New: () => new NotOpen(),
      Open: (open) =>
        open.held + cmd.amount > 900 ? new Full() : [new Stored({ amount: cmd.amount })],
      Sealed: () => new NotOpen(),
    }),
  // An object pattern with a predicate: an open cubby that holds enough.
  Take: (cubby: CubbyState, cmd: { readonly amount: number }) =>
    Match.value(cubby).pipe(
      Match.when({ _tag: "Open", held: (held: number) => held >= cmd.amount }, () => [
        new Taken({ amount: cmd.amount }),
      ]),
      Match.tag("Open", () => new NotEnough()),
      Match.orElse(() => new NotOpen()),
    ),
  Seal: (cubby: CubbyState) =>
    Match.value(cubby).pipe(
      Match.not({ _tag: "Open" }, () => new NotOpen()),
      Match.orElse(() => [new Sealed({})]),
    ),
};

const evolve = {
  Opened: () => ({ _tag: "Open" as const, held: 0 }),
  Stored: (cubby: CubbyState, event: Stored) => ({
    _tag: "Open" as const,
    held: held(cubby) + event.amount,
  }),
  Taken: (cubby: CubbyState, event: Taken) => ({
    _tag: "Open" as const,
    held: held(cubby) - event.amount,
  }),
  Sealed: (cubby: CubbyState) =>
    Match.value(cubby).pipe(
      Match.tagsExhaustive({
        New: () => ({ _tag: "Sealed" as const, held: 0 }),
        Open: (open) => ({ _tag: "Sealed" as const, held: open.held }),
        Sealed: (sealed) => sealed,
      }),
    ),
};

/** A cubby, with every handler and rule written with `effect/Match`. */
export class Cubby extends Domain.Aggregate("Cubby", {
  id: Schema.String,
  state: CubbyState,
  initial: { _tag: "New" },
  invariants: {
    NeverNegative: (cubby) => held(cubby) >= 0,
    AtMostFiveHundred: (cubby) => held(cubby) <= 500,
  },
  transitions: {
    // A sealed cubby keeps what it held.
    SealedKeepsItsHold: ({ before, after }) =>
      Match.value(before).pipe(
        Match.tag("Sealed", (sealed) => after._tag === "Sealed" && after.held === sealed.held),
        Match.orElse(() => true),
      ),
  },
  commands: [Open, Store, Take, Seal],
  keyOf: (cmd) => cmd.id,
  decide: commands,
  evolve,
}) {}

/** The same cubby, with a grab that never asks whether it holds enough. */
export class GrabbyCubby extends Domain.Aggregate("GrabbyCubby", {
  id: Schema.String,
  state: CubbyState,
  initial: { _tag: "New" },
  invariants: { NeverNegative: (cubby) => held(cubby) >= 0 },
  commands: [Open, Store, Grab],
  keyOf: (cmd) => cmd.id,
  decide: {
    Open: commands.Open,
    Store: commands.Store,
    Grab: (cubby, cmd) =>
      Match.value(cubby).pipe(
        Match.tag("Open", () => [new Taken({ amount: cmd.amount })]),
        Match.orElse(() => new NotOpen()),
      ),
  },
  evolve: { Opened: evolve.Opened, Stored: evolve.Stored, Taken: evolve.Taken },
}) {}

export class Cubbies extends Domain.Model("Cubbies", { aggregates: [Cubby] }) {}
export class CubbiesApi extends Domain.Api("CubbiesApi", {
  model: Cubbies,
  commands: ["Open", "Store", "Take", "Seal"],
}) {}

export class Grabby extends Domain.Model("Grabby", { aggregates: [GrabbyCubby] }) {}
export class GrabbyApi extends Domain.Api("GrabbyApi", {
  model: Grabby,
  commands: ["Open", "Store", "Grab"],
}) {}
