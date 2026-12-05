import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

const Count = Schema.Int.check(Schema.isGreaterThan(0));

export class TinShelved extends Domain.Event("TinShelved", { shelf: Schema.String }) {}
export class TinFilled extends Domain.Event("TinFilled", { amount: Count }) {}
export class TinEmptied extends Domain.Event("TinEmptied", { amount: Count }) {}
export class NoTin extends Domain.Rejection("NoTin", {}) {}
export class NotEnough extends Domain.Rejection("NotEnough", {}) {}

export class ShelveTin extends Domain.Command("ShelveTin", {
  input: { id: Schema.String, shelf: Schema.String },
  events: [TinShelved],
  rejects: [NoTin],
}) {}
export class FillTin extends Domain.Command("FillTin", {
  input: { id: Schema.String, amount: Count },
  events: [TinFilled],
  rejects: [NoTin],
}) {}
export class EmptyTin extends Domain.Command("EmptyTin", {
  input: { id: Schema.String, amount: Count },
  events: [TinEmptied],
  rejects: [NoTin, NotEnough],
}) {}

/** A tin on a shelf, and how much is in it. */
export class Tin extends Domain.Aggregate("Tin", {
  id: Schema.String,
  state: Schema.Union([
    Schema.TaggedStruct("Unshelved", {}),
    Schema.TaggedStruct("Shelved", { shelf: Schema.String, held: Schema.Int }),
  ]),
  initial: { _tag: "Unshelved" },
  commands: [ShelveTin, FillTin, EmptyTin],
  keyOf: (cmd) => cmd.id,
  decide: {
    ShelveTin: (tin, cmd) =>
      tin._tag === "Unshelved" ? [new TinShelved({ shelf: cmd.shelf })] : new NoTin(),
    FillTin: (tin, cmd) =>
      tin._tag === "Shelved" ? [new TinFilled({ amount: cmd.amount })] : new NoTin(),
    EmptyTin: (tin, cmd) =>
      tin._tag !== "Shelved"
        ? new NoTin()
        : cmd.amount > tin.held
          ? new NotEnough()
          : [new TinEmptied({ amount: cmd.amount })],
  },
  evolve: {
    TinShelved: (_, event) => ({ _tag: "Shelved" as const, shelf: event.shelf, held: 0 }),
    TinFilled: (tin, event) =>
      tin._tag === "Shelved" ? { ...tin, held: tin.held + event.amount } : tin,
    TinEmptied: (tin, event) =>
      tin._tag === "Shelved" ? { ...tin, held: tin.held - event.amount } : tin,
  },
}) {}

/** What a tin's label says is in it: a label for each tin, written as the tin is filled. */
export class Label extends Domain.View("Label", {
  from: [Tin],
  key: Tin,
  state: Schema.Struct({ amount: Schema.Int }),
  initial: { amount: 0 },
  evolve: {
    TinFilled: (label, event) => ({ amount: label.amount + event.amount }),
    TinEmptied: (label, event) => ({ amount: label.amount - event.amount }),
  },
}) {}

/** Everything in every tin, as one number under one key. */
export class Stockroom extends Domain.View("Stockroom", {
  from: [Tin],
  key: Schema.String,
  keyOf: { Tin: () => "all" },
  state: Schema.Struct({ total: Schema.Int }),
  initial: { total: 0 },
  evolve: {
    TinFilled: (room, event) => ({ total: room.total + event.amount }),
    TinEmptied: (room, event) => ({ total: room.total - event.amount }),
  },
}) {}

const held = (tin: { readonly state: { readonly _tag: string; readonly held?: number } }): number =>
  tin.state._tag === "Shelved" ? tin.state.held! : 0;

/**
 * Tins, and two things read of them: each tin's label, and the stockroom's total. A label
 * says what its tin holds, the total is what every tin holds, and neither is ever below
 * nothing.
 */
export class Pantries extends Domain.Model("Pantries", {
  aggregates: [Tin],
  views: [Label, Stockroom],
  invariants: {
    ALabelSaysWhatItsTinHolds: (m) =>
      m.Label.every((label) =>
        m.Tin.every((tin) => tin.id !== label.id || held(tin) === label.state.amount),
      ),
    NoLabelIsBelowNothing: (m) => m.Label.every((label) => label.state.amount >= 0),
    TheStockroomHoldsEveryTin: (m) =>
      m.Stockroom.every(
        (room) => room.state.total === m.Tin.map(held).reduce((sum, one) => sum + one, 0),
      ),
  },
}) {}

export class PantriesApi extends Domain.Api("PantriesApi", {
  model: Pantries,
  commands: ["ShelveTin", "FillTin", "EmptyTin"],
  views: [],
  streams: [],
  queries: [],
}) {}

/** A label that is written as its tin is filled, and not as it is emptied. */
export class Smudge extends Domain.View("Smudge", {
  from: [Tin],
  key: Tin,
  state: Schema.Struct({ amount: Schema.Int }),
  initial: { amount: 0 },
  evolve: {
    TinFilled: (label, event) => ({ amount: label.amount + event.amount }),
    TinEmptied: (label) => label,
  },
}) {}

/** A total that counts what is taken out as put in. */
export class Muddle extends Domain.View("Muddle", {
  from: [Tin],
  key: Schema.String,
  keyOf: { Tin: () => "all" },
  state: Schema.Struct({ total: Schema.Int }),
  initial: { total: 0 },
  evolve: {
    TinFilled: (room, event) => ({ total: room.total + event.amount }),
    TinEmptied: (room, event) => ({ total: room.total + event.amount }),
  },
}) {}

/** The same pantry read wrong: a tin emptied still says what it held, and the total grows. */
export class Smudged extends Domain.Model("Smudged", {
  aggregates: [Tin],
  views: [Smudge, Muddle],
  invariants: {
    ALabelSaysWhatItsTinHolds: (m) =>
      m.Smudge.every((label) =>
        m.Tin.every((tin) => tin.id !== label.id || held(tin) === label.state.amount),
      ),
    TheStockroomHoldsEveryTin: (m) =>
      m.Muddle.every(
        (room) => room.state.total === m.Tin.map(held).reduce((sum, one) => sum + one, 0),
      ),
  },
}) {}

export class SmudgedApi extends Domain.Api("SmudgedApi", {
  model: Smudged,
  commands: ["ShelveTin", "FillTin", "EmptyTin"],
  views: [],
  streams: [],
  queries: [],
}) {}
