import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export class Placed extends Domain.Event("Placed", { at: Schema.DateTimeUtc }) {}
export class Refused extends Domain.Event("Refused", {}) {}
export class Place extends Domain.Command("Place", {
  input: { id: Schema.String },
  events: [Placed],
}) {}
export class Refuse extends Domain.Command("Refuse", {
  input: { id: Schema.String },
  events: [Refused],
}) {}

/** An order that records when it was placed. */
export class Tollgate extends Domain.Aggregate("Tollgate", {
  id: Schema.String,
  state: Schema.Struct({ placed: Schema.Boolean, refused: Schema.Boolean }),
  initial: { placed: false, refused: false },
  commands: [Place, Refuse],
  keyOf: (command) => command.id,
  invariants: { OnlyAPlacedOneIsRefused: (order) => order.placed || !order.refused },
  decide: {
    Place: (order, _, { now }) => (order.placed ? [] : [new Placed({ at: now })]),
    Refuse: (order) => (order.placed && !order.refused ? [new Refused({})] : []),
  },
  evolve: {
    Placed: (order) => ({ ...order, placed: true }),
    Refused: (order) => ({ ...order, refused: true }),
  },
}) {}

/** An external system that fails with a rejection of the model's. */
export class Declined extends Domain.Rejection("Declined", { code: Schema.Int }) {}
export class Till extends Domain.ExternalSystem("Till", {
  charge: { args: { order: Schema.String }, success: {}, error: [Declined] },
}) {}

export class Charging extends Domain.Policy("Charging", { from: Tollgate, on: [Placed] }) {}
export const ChargingLive = Charging.toLayer(
  Effect.gen(function* () {
    const till = yield* Till;
    const orders = yield* Tollgate;
    return Effect.fn(function* ({ source }) {
      yield* till.charge({ order: source.id }).pipe(
        Effect.asVoid,
        Effect.catchTag("Declined", () =>
          orders.send(new Refuse({ id: source.id })).pipe(Effect.asVoid),
        ),
      );
    });
  }),
);

export class Tollgates extends Domain.Model("Tollgates", {
  aggregates: [Tollgate],
  policies: [Charging],
  sometimes: {
    OneIsRefused: ({ Tollgate }) => Tollgate.some(({ state }) => state.refused),
  },
}) {}
export class TollgatesApi extends Domain.Api("TollgatesApi", {
  model: Tollgates,
  commands: ["Place"],
  views: [],
  streams: [],
  queries: [],
}) {}
