import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

const Amount = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 3 }));

export class Added extends Domain.Event("Added", { amount: Amount }) {}
export class Emptied extends Domain.Event("Emptied", {}) {}
export class Halved extends Domain.Event("Halved", {}) {}

export class Add extends Domain.Command("Add", {
  input: { id: Schema.String, amount: Amount },
  events: [Added],
}) {}
export class Empty extends Domain.Command("Empty", {
  input: { id: Schema.String },
  events: [Emptied],
}) {}
export class Halve extends Domain.Command("Halve", {
  input: { id: Schema.String },
  events: [Halved],
}) {}

/** A basket: it keeps each thing put in it, and how many and how much that comes to. */
export class Basket extends Domain.Aggregate("Basket", {
  id: Schema.String,
  state: Schema.Struct({
    items: Schema.Array(Schema.Int),
    count: Schema.Int,
    total: Schema.Int,
  }),
  initial: { items: [], count: 0, total: 0 },
  invariants: {
    // Of the fields that are no list.
    CountIsNotBelowNothing: (basket) => basket.count >= 0,
    // Of what the list holds: kept by adding one that is so, and by taking some out.
    EveryItemIsAbove: (basket) => basket.items.every((item) => item > 0),
    CountIsHowMany: (basket) => basket.count === basket.items.length,
    TotalIsTheSum: (basket) => basket.total === basket.items.reduce((sum, item) => sum + item, 0),
    // Not so: three can be added, and a second thing can.
    NoItemIsThree: (basket) => basket.items.every((item) => item !== 3),
    HoldsAtMostOne: (basket) => basket.items.length <= 1,
    // So, and nothing a proof follows: the first of a list is read by its place.
    TheFirstIsAbove: (basket) => basket.items.length === 0 || (basket.items[0] ?? 1) > 0,
  },
  commands: [Add, Empty, Halve],
  keyOf: (cmd) => cmd.id,
  decide: {
    Add: (_, command) => [new Added({ amount: command.amount })],
    Empty: () => [new Emptied({})],
    Halve: () => [new Halved({})],
  },
  evolve: {
    Added: (basket, event) => ({
      items: [...basket.items, event.amount],
      count: basket.count + 1,
      total: basket.total + event.amount,
    }),
    Emptied: () => ({ items: [], count: 0, total: 0 }),
    // Keeps the items past one: how many are left, and what they come to, is counted again.
    Halved: (basket) => {
      const kept = basket.items.filter((item) => item > 1);
      return {
        items: kept,
        count: kept.length,
        total: kept.reduce((sum, item) => sum + item, 0),
      };
    },
  },
}) {}

export class Baskets extends Domain.Model("Baskets", { aggregates: [Basket] }) {}

export class BasketsApi extends Domain.Api("BasketsApi", {
  model: Baskets,
  commands: ["Add", "Empty", "Halve"],
  views: [],
  streams: [],
  queries: [],
}) {}
