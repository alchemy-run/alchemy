import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
export class Opened extends Domain.Event("Opened", { ids: Schema.Array(Schema.String) }) {}
export class Rung extends Domain.Event("Rung", {}) {}
export class Open extends Domain.Command("Open", {
  input: { id: Schema.String, ids: Schema.Array(Schema.String) },
  events: [Opened],
}) {}
export class Ring extends Domain.Command("Ring", {
  input: { id: Schema.String },
  events: [Rung],
}) {}
export class Desk extends Domain.Aggregate("Desk", {
  id: Schema.String,
  state: Schema.Struct({ ids: Schema.Array(Schema.String) }),
  initial: { ids: [] },
  commands: [Open],
  keyOf: (c) => c.id,
  decide: {
    Open: (s, c) => (s.ids.length === 0 && c.ids.length > 0 ? [new Opened({ ids: c.ids })] : []),
  },
  evolve: { Opened: (_, e) => ({ ids: e.ids }) },
}) {}
export class Bell extends Domain.Aggregate("Bell", {
  id: Schema.String,
  state: Schema.Struct({ rung: Schema.Int }),
  initial: { rung: 0 },
  commands: [Ring],
  keyOf: (c) => c.id,
  decide: { Ring: () => [new Rung({})] },
  evolve: { Rung: (s) => ({ rung: s.rung + 1 }) },
}) {}
export class Ringer extends Domain.Policy("Ringer", { from: Desk, on: [Opened] }) {}
export const RingerLive = Ringer.toLayer(
  Effect.gen(function* () {
    const bells = yield* Bell;
    return Effect.fn(function* ({ event }) {
      for (const id of event.ids) yield* bells.send(new Ring({ id }));
    });
  }),
);
/**
 * Opening a desk rings the bell of each id it lists: as many as there are, and one twice where
 * it is listed twice.
 */
export class Fan extends Domain.Model("Fan", {
  aggregates: [Desk, Bell],
  policies: [Ringer],
  invariants: {
    RungAtMostOnce: (m) => m.Bell.every((b) => b.state.rung <= 1),
    NoMoreRingsThanDesks: (m) =>
      m.Bell.flatMap((b) => b.events).length <= m.Desk.flatMap((d) => d.events).length,
    RungIsCounted: (m) => m.Bell.every((b) => b.state.rung >= 0),
  },
}) {}
export class FanApi extends Domain.Api("FanApi", {
  model: Fan,
  commands: ["Open"],
  views: [],
  streams: [],
  queries: [],
}) {}
