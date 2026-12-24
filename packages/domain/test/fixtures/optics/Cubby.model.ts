import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";
import * as Optic from "effect/Optic";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

export const Free = Schema.TaggedStruct("Free", {});
export const Rented = Schema.TaggedStruct("Rented", {
  owner: Schema.String,
  items: Schema.Int,
  limit: Schema.Int,
});
export const CubbyState = Schema.Union([Free, Rented]);
export type CubbyState = typeof CubbyState.Type;

// What decide reads and evolve writes, each through an optic on the rented cubby.
const rented = Optic.id<CubbyState>().tag("Rented");
const items = rented.key("items");
const room = rented.pick(["items", "limit"]);

export class CubbyRented extends Domain.Event("CubbyRented", {
  owner: Schema.String,
  limit: Schema.Int,
}) {}

export class ItemsStored extends Domain.Event("ItemsStored", { count: Schema.Int }) {}

export class ItemsTaken extends Domain.Event("ItemsTaken", { count: Schema.Int }) {}

export class AlreadyRented extends Domain.Rejection("AlreadyRented", {}) {}

export class NotRented extends Domain.Rejection("NotRented", {}) {}

export class NoRoom extends Domain.Rejection("NoRoom", {}) {}

const count = Schema.Int.check(Schema.isGreaterThan(0));

export class Rent extends Domain.Command("Rent", {
  input: { id: Schema.String, owner: Schema.String, limit: count },
  events: [CubbyRented],
  rejects: [AlreadyRented],
}) {}

export class Store extends Domain.Command("Store", {
  input: { id: Schema.String, count },
  events: [ItemsStored],
  rejects: [NotRented, NoRoom],
}) {}

export class Take extends Domain.Command("Take", {
  input: { id: Schema.String, count },
  events: [ItemsTaken],
  rejects: [NotRented, NoRoom],
}) {}

export class Cram extends Domain.Command("Cram", {
  input: { id: Schema.String, count },
  events: [ItemsStored],
  rejects: [NotRented],
}) {}

/** A cubby that holds up to its limit. Cram stores past the limit. */
export class Cubby extends Domain.Aggregate("Cubby", {
  id: Schema.String,
  state: CubbyState,
  initial: { _tag: "Free" },
  invariants: {
    NeverOverfull: (cubby) =>
      Result.match(room.getResult(cubby), {
        onFailure: () => true,
        onSuccess: ({ items, limit }) => items >= 0 && items <= limit,
      }),
  },
  commands: [Rent, Store, Take, Cram],
  keyOf: (cmd) => cmd.id,
  decide: {
    Rent: (state, cmd) =>
      Result.isSuccess(rented.getResult(state))
        ? new AlreadyRented({})
        : [new CubbyRented({ owner: cmd.owner, limit: cmd.limit })],
    Store: Effect.fn(function* (state, cmd) {
      const { items, limit } = yield* Effect.fromResult(room.getResult(state)).pipe(
        Effect.mapError(() => new NotRented({})),
      );
      if (items + cmd.count > limit) return yield* new NoRoom({});
      return [new ItemsStored({ count: cmd.count })];
    }),
    Take: (state, cmd) =>
      Result.match(items.getResult(state), {
        onFailure: () => new NotRented({}),
        onSuccess: (held) =>
          held < cmd.count ? new NoRoom({}) : [new ItemsTaken({ count: cmd.count })],
      }),
    // Reads how many are held, never the limit.
    Cram: (state, cmd) =>
      Result.isFailure(items.getResult(state))
        ? new NotRented({})
        : [new ItemsStored({ count: cmd.count })],
  },
  evolve: {
    CubbyRented: (_, event) => Rented.make({ owner: event.owner, items: 0, limit: event.limit }),
    ItemsStored: (state, event) => items.modify((held) => held + event.count)(state),
    ItemsTaken: (state, event) =>
      Optic.replace(state, items, Result.getOrElse(items.getResult(state), () => 0) - event.count),
  },
}) {}

/** The same cubby without Cram: every rule holds, and Verify proves it. */
export class TidyCubby extends Domain.Aggregate("TidyCubby", {
  id: Schema.String,
  state: CubbyState,
  initial: { _tag: "Free" },
  invariants: {
    NeverOverfull: (cubby) =>
      Result.match(room.getResult(cubby), {
        onFailure: () => true,
        onSuccess: ({ items, limit }) => items >= 0 && items <= limit,
      }),
  },
  commands: [Rent, Store, Take],
  keyOf: (cmd) => cmd.id,
  decide: {
    Rent: (state, cmd) =>
      Result.isSuccess(rented.getResult(state))
        ? new AlreadyRented({})
        : [new CubbyRented({ owner: cmd.owner, limit: cmd.limit })],
    Store: Effect.fn(function* (state, cmd) {
      const { items, limit } = yield* Effect.fromResult(room.getResult(state)).pipe(
        Effect.mapError(() => new NotRented({})),
      );
      if (items + cmd.count > limit) return yield* new NoRoom({});
      return [new ItemsStored({ count: cmd.count })];
    }),
    Take: (state, cmd) =>
      Result.match(items.getResult(state), {
        onFailure: () => new NotRented({}),
        onSuccess: (held) =>
          held < cmd.count ? new NoRoom({}) : [new ItemsTaken({ count: cmd.count })],
      }),
  },
  evolve: {
    CubbyRented: (_, event) => Rented.make({ owner: event.owner, items: 0, limit: event.limit }),
    ItemsStored: (state, event) => items.modify((held) => held + event.count)(state),
    ItemsTaken: (state, event) =>
      Optic.replace(state, items, Result.getOrElse(items.getResult(state), () => 0) - event.count),
  },
}) {}

export class Cubbys extends Domain.Model("Cubbys", { aggregates: [Cubby] }) {}

export class CubbysApi extends Domain.Api("CubbysApi", {
  model: Cubbys,
  commands: ["Rent", "Store", "Take", "Cram"],
  views: [],
  streams: [],
  queries: [],
}) {}

export class TidyCubbys extends Domain.Model("TidyCubbys", { aggregates: [TidyCubby] }) {}

export class TidyCubbysApi extends Domain.Api("TidyCubbysApi", {
  model: TidyCubbys,
  commands: ["Rent", "Store", "Take"],
  views: [],
  streams: [],
  queries: [],
}) {}
