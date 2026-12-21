import * as Domain from "@alchemy.run/domain";
import * as Optic from "effect/Optic";
import * as Schema from "effect/Schema";

export class Card extends Schema.TaggedClass<Card>()("Card", {
  points: Schema.Int,
  level: Schema.Int,
}) {}

export const BadgeState = Schema.Struct({ holder: Schema.String, card: Card });
export type BadgeState = typeof BadgeState.Type;

// An instance of a class is written through its fields: `Schema.toIso` makes a new one.
const card = Optic.id<BadgeState>().key("card").compose(Schema.toIso(Card));
const points = card.key("points");
const level = card.key("level");

export class Earned extends Domain.Event("Earned", { points: Schema.Int }) {}

export class Redeemed extends Domain.Event("Redeemed", { points: Schema.Int }) {}

export class Promoted extends Domain.Event("Promoted", {}) {}

export class Reissued extends Domain.Event("Reissued", {}) {}

export class Polished extends Domain.Event("Polished", {}) {}

export class Penalized extends Domain.Event("Penalized", { points: Schema.Int }) {}

export class TooFew extends Domain.Rejection("TooFew", {}) {}

const amount = Schema.Int.check(Schema.isGreaterThan(0));

export class Earn extends Domain.Command("Earn", {
  input: { id: Schema.String, points: amount },
  events: [Earned],
}) {}

export class Redeem extends Domain.Command("Redeem", {
  input: { id: Schema.String, points: amount },
  events: [Redeemed],
  rejects: [TooFew],
}) {}

export class Promote extends Domain.Command("Promote", {
  input: { id: Schema.String },
  events: [Promoted],
  rejects: [TooFew],
}) {}

export class Reissue extends Domain.Command("Reissue", {
  input: { id: Schema.String },
  events: [Reissued],
}) {}

export class Polish extends Domain.Command("Polish", {
  input: { id: Schema.String },
  events: [Polished],
}) {}

export class Penalize extends Domain.Command("Penalize", {
  input: { id: Schema.String, points: amount },
  events: [Penalized],
}) {}

/** A loyalty card. Penalize takes points the card may not have; Polish writes into the card itself. */
export class Badge extends Domain.Aggregate("Badge", {
  id: Schema.String,
  state: BadgeState,
  initial: { holder: "", card: new Card({ points: 0, level: 0 }) },
  invariants: {
    PointsNeverNegative: (state) => points.get(state) >= 0,
    LevelWithinPoints: (state) => state.card.level <= state.card.points,
  },
  commands: [Earn, Redeem, Promote, Reissue, Polish, Penalize],
  keyOf: (cmd) => cmd.id,
  decide: {
    Earn: (_, cmd) => [new Earned({ points: cmd.points })],
    Redeem: (state, cmd) =>
      points.get(state) < cmd.points || points.get(state) - cmd.points < level.get(state)
        ? new TooFew({})
        : [new Redeemed({ points: cmd.points })],
    Promote: (state) =>
      level.get(state) + 1 > points.get(state) ? new TooFew({}) : [new Promoted({})],
    Reissue: () => [new Reissued({})],
    Polish: () => [new Polished({})],
    Penalize: (_, cmd) => [new Penalized({ points: cmd.points })],
  },
  evolve: {
    Earned: (state, event) => points.modify((held) => held + event.points)(state),
    Redeemed: (state, event) => Optic.replace(state, points, points.get(state) - event.points),
    Promoted: (state) => level.modify((held) => held + 1)(state),
    Reissued: (state) => ({ ...state, card: Card.make({ points: 0, level: 0 }) }),
    // Throws: an optic copies the object it writes into, and refuses to copy an instance.
    Polished: (state) =>
      Optic.id<BadgeState>()
        .key("card")
        .key("level")
        .modify((held) => held)(state),
    Penalized: (state, event) => points.modify((held) => held - event.points)(state),
  },
}) {}

export class Badges extends Domain.Model("Badges", { aggregates: [Badge] }) {}

export class BadgesApi extends Domain.Api("BadgesApi", {
  model: Badges,
  commands: ["Earn", "Redeem", "Promote", "Reissue", "Polish", "Penalize"],
  views: [],
  streams: [],
  queries: [],
}) {}
