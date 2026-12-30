import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

// Lists a state holds, and what real code does with one: looks for an item by its key, takes it
// out, changes it, counts, adds up. Nothing is known of a list but what its schema says.

const Count = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 99 }));
const Price = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 100000 }));

/** A cart holds a line for each thing in it. */
const Line = Schema.Struct({ sku: Schema.String, price: Price, count: Count });

export class LineAdded extends Domain.Event("LineAdded", {
  sku: Schema.String,
  price: Price,
  count: Count,
}) {}
export class LineRemoved extends Domain.Event("LineRemoved", { sku: Schema.String }) {}
export class LineChanged extends Domain.Event("LineChanged", {
  sku: Schema.String,
  count: Count,
}) {}
export class CartPaid extends Domain.Event("CartPaid", {}) {}
export class CartRefused extends Domain.Rejection("CartRefused", {}) {}
export class AddLine extends Domain.Command("AddLine", {
  input: { id: Schema.String, sku: Schema.String, price: Price, count: Count },
  events: [LineAdded],
  rejects: [CartRefused],
}) {}
export class RemoveLine extends Domain.Command("RemoveLine", {
  input: { id: Schema.String, sku: Schema.String },
  events: [LineRemoved],
  rejects: [CartRefused],
}) {}
export class ChangeLine extends Domain.Command("ChangeLine", {
  input: { id: Schema.String, sku: Schema.String, count: Count },
  events: [LineChanged],
  rejects: [CartRefused],
}) {}
export class PayCart extends Domain.Command("PayCart", {
  input: { id: Schema.String },
  events: [CartPaid],
  rejects: [CartRefused],
}) {}

export class Cart extends Domain.Aggregate("Cart", {
  id: Schema.String,
  state: Schema.Struct({ lines: Schema.Array(Line), paid: Schema.Boolean }),
  initial: { lines: [], paid: false },
  invariants: {
    EveryLineHasSome: (cart) => cart.lines.every((line) => line.count > 0),
    AtMostTenLines: (cart) => cart.lines.length <= 10,
    APaidCartIsNotEmpty: (cart) => !cart.paid || cart.lines.length > 0,
    NoSkuTwice: (cart) =>
      cart.lines.every((line) => cart.lines.filter((other) => other.sku === line.sku).length === 1),
    ComesToNoLessThanNothing: (cart) =>
      cart.lines.reduce((sum, line) => sum + line.price * line.count, 0) >= 0,
    // Not so: a second can be added, and five of a thing.
    AtMostOneLine: (cart) => cart.lines.length <= 1,
    NoLineIsOfFive: (cart) => cart.lines.every((line) => line.count !== 5),
  },
  commands: [AddLine, RemoveLine, ChangeLine, PayCart],
  keyOf: (cmd) => cmd.id,
  decide: {
    AddLine: (cart, cmd) =>
      cart.paid || cart.lines.length >= 10 || cart.lines.some((line) => line.sku === cmd.sku)
        ? new CartRefused()
        : [new LineAdded({ sku: cmd.sku, price: cmd.price, count: cmd.count })],
    RemoveLine: (cart, cmd) =>
      cart.paid || !cart.lines.some((line) => line.sku === cmd.sku)
        ? new CartRefused()
        : [new LineRemoved({ sku: cmd.sku })],
    ChangeLine: (cart, cmd) => {
      const line = cart.lines.find((line) => line.sku === cmd.sku);
      if (cart.paid || line === undefined) return new CartRefused();
      return line.count === cmd.count ? [] : [new LineChanged({ sku: cmd.sku, count: cmd.count })];
    },
    PayCart: (cart) =>
      cart.paid || cart.lines.length === 0 ? new CartRefused() : [new CartPaid({})],
  },
  evolve: {
    LineAdded: (cart, e) => ({
      ...cart,
      lines: [...cart.lines, { sku: e.sku, price: e.price, count: e.count }],
    }),
    LineRemoved: (cart, e) => ({ ...cart, lines: cart.lines.filter((line) => line.sku !== e.sku) }),
    LineChanged: (cart, e) => ({
      ...cart,
      lines: cart.lines.map((line) => (line.sku === e.sku ? { ...line, count: e.count } : line)),
    }),
    CartPaid: (cart) => ({ ...cart, paid: true }),
  },
}) {}

/** A team is its members, by name. */
export class Founded extends Domain.Event("Founded", { owner: Schema.String }) {}
export class Joined extends Domain.Event("Joined", { who: Schema.String }) {}
export class Left extends Domain.Event("Left", { who: Schema.String }) {}
export class TeamRefused extends Domain.Rejection("TeamRefused", {}) {}
export class Found extends Domain.Command("Found", {
  input: { id: Schema.String, owner: Schema.String },
  events: [Founded],
  rejects: [TeamRefused],
}) {}
export class Join extends Domain.Command("Join", {
  input: { id: Schema.String, who: Schema.String },
  events: [Joined],
  rejects: [TeamRefused],
}) {}
export class Leave extends Domain.Command("Leave", {
  input: { id: Schema.String, who: Schema.String },
  events: [Left],
  rejects: [TeamRefused],
}) {}
export class Team extends Domain.Aggregate("Team", {
  id: Schema.String,
  state: Schema.Struct({
    owner: Schema.NullOr(Schema.String),
    members: Schema.Array(Schema.String),
  }),
  initial: { owner: null, members: [] },
  invariants: {
    TheOwnerIsAMember: (team) => team.owner === null || team.members.includes(team.owner),
    NobodyWithoutAnOwner: (team) => team.owner !== null || team.members.length === 0,
    AtMostFive: (team) => team.members.length <= 5,
    NobodyTwice: (team) =>
      team.members.every((who) => team.members.filter((other) => other === who).length === 1),
    // Not so: others join.
    TheOwnerIsAlone: (team) => team.members.every((who) => who === team.owner),
  },
  commands: [Found, Join, Leave],
  keyOf: (cmd) => cmd.id,
  decide: {
    Found: (team, cmd) =>
      team.owner === null ? [new Founded({ owner: cmd.owner })] : new TeamRefused(),
    Join: (team, cmd) =>
      team.owner === null || team.members.length >= 5 || team.members.includes(cmd.who)
        ? new TeamRefused()
        : [new Joined({ who: cmd.who })],
    Leave: (team, cmd) =>
      cmd.who === team.owner || !team.members.includes(cmd.who)
        ? new TeamRefused()
        : [new Left({ who: cmd.who })],
  },
  evolve: {
    Founded: (_, e) => ({ owner: e.owner, members: [e.owner] }),
    Joined: (team, e) => ({ ...team, members: [...team.members, e.who] }),
    Left: (team, e) => ({ ...team, members: team.members.filter((who) => who !== e.who) }),
  },
}) {}

/** A list of things to do closes itself with the last of them. */
const Item = Schema.Struct({ key: Schema.String, done: Schema.Boolean });
export class ItemPut extends Domain.Event("ItemPut", { key: Schema.String }) {}
export class ItemDone extends Domain.Event("ItemDone", { key: Schema.String }) {}
export class ListClosed extends Domain.Event("ListClosed", {}) {}
export class TodoRefused extends Domain.Rejection("TodoRefused", {}) {}
export class PutItem extends Domain.Command("PutItem", {
  input: { id: Schema.String, key: Schema.String },
  events: [ItemPut],
  rejects: [TodoRefused],
}) {}
export class DoItem extends Domain.Command("DoItem", {
  input: { id: Schema.String, key: Schema.String },
  events: [ItemDone, ListClosed],
  rejects: [TodoRefused],
}) {}
export class Todo extends Domain.Aggregate("Todo", {
  id: Schema.String,
  state: Schema.Struct({ items: Schema.Array(Item), closed: Schema.Boolean }),
  initial: { items: [], closed: false },
  invariants: {
    AClosedListIsDone: (todo) => !todo.closed || todo.items.every((item) => item.done),
    ADoneListIsClosed: (todo) =>
      todo.closed || todo.items.length === 0 || todo.items.some((item) => !item.done),
  },
  commands: [PutItem, DoItem],
  keyOf: (cmd) => cmd.id,
  decide: {
    PutItem: (todo, cmd) =>
      todo.closed || todo.items.some((item) => item.key === cmd.key)
        ? new TodoRefused()
        : [new ItemPut({ key: cmd.key })],
    DoItem: (todo, cmd) => {
      const item = todo.items.find((item) => item.key === cmd.key);
      if (!item || item.done) return new TodoRefused();
      const last = todo.items.every((other) => other.done || other.key === cmd.key);
      return last
        ? [new ItemDone({ key: cmd.key }), new ListClosed({})]
        : [new ItemDone({ key: cmd.key })];
    },
  },
  evolve: {
    ItemPut: (todo, e) => ({ ...todo, items: [...todo.items, { key: e.key, done: false }] }),
    ItemDone: (todo, e) => ({
      ...todo,
      items: todo.items.map((item) => (item.key === e.key ? { ...item, done: true } : item)),
    }),
    ListClosed: (todo) => ({ ...todo, closed: true }),
  },
}) {}

/** A bill keeps what its charges come to. */
const Charge = Schema.Struct({ key: Schema.String, amount: Price });
export class Charged extends Domain.Event("Charged", { key: Schema.String, amount: Price }) {}
export class Waived extends Domain.Event("Waived", { key: Schema.String, amount: Price }) {}
export class BillRefused extends Domain.Rejection("BillRefused", {}) {}
export class ChargeTo extends Domain.Command("ChargeTo", {
  input: { id: Schema.String, key: Schema.String, amount: Price },
  events: [Charged],
  rejects: [BillRefused],
}) {}
export class Waive extends Domain.Command("Waive", {
  input: { id: Schema.String, key: Schema.String },
  events: [Waived],
  rejects: [BillRefused],
}) {}
export class Bill extends Domain.Aggregate("Bill", {
  id: Schema.String,
  state: Schema.Struct({ charges: Schema.Array(Charge), total: Schema.Int }),
  initial: { charges: [], total: 0 },
  invariants: {
    NoKeyTwice: (bill) =>
      bill.charges.every(
        (one) => bill.charges.filter((other) => other.key === one.key).length === 1,
      ),
    TheTotalIsTheSum: (bill) =>
      bill.total === bill.charges.reduce((sum, charge) => sum + charge.amount, 0),
    OwesNoLessThanNothing: (bill) => bill.total >= 0,
  },
  commands: [ChargeTo, Waive],
  keyOf: (cmd) => cmd.id,
  decide: {
    ChargeTo: (bill, cmd) =>
      bill.charges.some((charge) => charge.key === cmd.key)
        ? new BillRefused()
        : [new Charged({ key: cmd.key, amount: cmd.amount })],
    Waive: (bill, cmd) => {
      const found = bill.charges.find((charge) => charge.key === cmd.key);
      return found ? [new Waived({ key: found.key, amount: found.amount })] : new BillRefused();
    },
  },
  evolve: {
    Charged: (bill, e) => ({
      charges: [...bill.charges, { key: e.key, amount: e.amount }],
      total: bill.total + e.amount,
    }),
    Waived: (bill, e) => ({
      charges: bill.charges.filter((charge) => charge.key !== e.key),
      total: bill.total - e.amount,
    }),
  },
}) {}

/** A room of seats, each free or somebody's: a field that is one thing or another. */
const RoomSeat = Schema.Struct({
  row: Schema.String,
  by: Schema.NullOr(Schema.String),
  price: Price,
});

export class SeatsSetOut extends Domain.Event("SeatsSetOut", { seats: Schema.Array(RoomSeat) }) {}
export class SeatTaken extends Domain.Event("SeatTaken", {
  row: Schema.String,
  by: Schema.String,
}) {}
export class SeatFreed extends Domain.Event("SeatFreed", { row: Schema.String }) {}
export class RoomRefused extends Domain.Rejection("RoomRefused", {}) {}
export class SetOutSeats extends Domain.Command("SetOutSeats", {
  input: {
    id: Schema.String,
    rows: Schema.Array(Schema.Struct({ row: Schema.String, price: Price })),
  },
  events: [SeatsSetOut],
  rejects: [RoomRefused],
}) {}
export class TakeSeat extends Domain.Command("TakeSeat", {
  input: { id: Schema.String, row: Schema.String, by: Schema.String },
  events: [SeatTaken],
  rejects: [RoomRefused],
}) {}
export class FreeSeat extends Domain.Command("FreeSeat", {
  input: { id: Schema.String, row: Schema.String },
  events: [SeatFreed],
  rejects: [RoomRefused],
}) {}
export class Room extends Domain.Aggregate("Room", {
  id: Schema.String,
  state: Schema.Struct({
    seats: Schema.Array(RoomSeat),
    taken: Schema.Int,
    open: Schema.Boolean,
  }),
  initial: { seats: [], taken: 0, open: false },
  invariants: {
    AClosedRoomIsEmpty: (room) => room.open || room.seats.length === 0,
    TakenIsHowManyAre: (room) =>
      room.taken === room.seats.filter((seat) => seat.by !== null).length,
    NoRowTwice: (room) =>
      room.seats.every((seat) => room.seats.filter((other) => other.row === seat.row).length === 1),
    NobodyIsNameless: (room) => room.seats.every((seat) => seat.by === null || seat.by !== ""),
    AtMostAllAreTaken: (room) => room.taken <= room.seats.length,
    // Not so: somebody can take two.
    NobodyHasTwo: (room) =>
      room.seats.every(
        (seat) =>
          seat.by === null || room.seats.filter((other) => other.by === seat.by).length === 1,
      ),
  },
  commands: [SetOutSeats, TakeSeat, FreeSeat],
  keyOf: (cmd) => cmd.id,
  decide: {
    SetOutSeats: (room, cmd) => {
      if (room.open || cmd.rows.length === 0) return new RoomRefused();
      const seats: Array<{ row: string; by: string | null; price: number }> = [];
      for (const { row, price } of cmd.rows) {
        if (cmd.rows.filter((other) => other.row === row).length > 1) return new RoomRefused();
        seats.push({ row, by: null, price });
      }
      return [new SeatsSetOut({ seats })];
    },
    TakeSeat: (room, cmd) => {
      const seat = room.seats.find((seat) => seat.row === cmd.row);
      if (!seat || seat.by !== null || cmd.by === "") return new RoomRefused();
      return [new SeatTaken({ row: cmd.row, by: cmd.by })];
    },
    FreeSeat: (room, cmd) =>
      room.seats.some((seat) => seat.row === cmd.row && seat.by !== null)
        ? [new SeatFreed({ row: cmd.row })]
        : new RoomRefused(),
  },
  evolve: {
    SeatsSetOut: (_, e) => ({
      seats: e.seats,
      taken: e.seats.filter((seat) => seat.by !== null).length,
      open: true,
    }),
    SeatTaken: (room, e) => ({
      ...room,
      seats: room.seats.map((seat) => (seat.row === e.row ? { ...seat, by: e.by } : seat)),
      taken: room.taken + 1,
    }),
    SeatFreed: (room, e) => ({
      ...room,
      seats: room.seats.map((seat) => {
        if (seat.row !== e.row) return seat;
        return { ...seat, by: null };
      }),
      taken: room.taken - 1,
    }),
  },
}) {}

export class Lists extends Domain.Model("Lists", { aggregates: [Cart, Team, Todo, Bill, Room] }) {}
export class ListsApi extends Domain.Api("ListsApi", {
  model: Lists,
  commands: [
    "AddLine",
    "RemoveLine",
    "ChangeLine",
    "PayCart",
    "Found",
    "Join",
    "Leave",
    "PutItem",
    "DoItem",
    "ChargeTo",
    "Waive",
    "SetOutSeats",
    "TakeSeat",
    "FreeSeat",
  ],
  views: [],
  streams: [],
  queries: [],
}) {}
