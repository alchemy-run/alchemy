import * as Domain from "@alchemy.run/domain";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";

export class Used extends Domain.Event("Used", { amount: Schema.Int, day: Schema.String }) {}

export class OverTheCap extends Domain.Rejection("OverTheCap", {}) {}

export class Use extends Domain.Command("Use", {
  input: { id: Schema.String, amount: Schema.Int },
  events: [Used],
  rejects: [OverTheCap],
}) {}

/** The most a meter gives in a day. */
export const CAP = 2;

/** A meter that gives no more than {@link CAP} in a day. What it gave starts again with each day. */
export class Meter extends Domain.Aggregate("Meter", {
  id: Schema.String,
  state: Schema.Struct({ day: Schema.NullOr(Schema.String), today: Schema.Int }),
  initial: { day: null, today: 0 },
  invariants: {
    NeverOverTheCapInADay: (meter) => meter.today <= CAP,
  },
  commands: [Use],
  keyOf: (cmd) => cmd.id,
  decide: {
    Use: (meter, cmd, { now }) => {
      const day = DateTime.formatIsoDateUtc(now);
      const today = meter.day === day ? meter.today : 0;
      return cmd.amount > 0 && today + cmd.amount <= CAP
        ? [new Used({ amount: cmd.amount, day })]
        : new OverTheCap();
    },
  },
  evolve: {
    Used: (meter, event) => ({
      day: event.day,
      today: (meter.day === event.day ? meter.today : 0) + event.amount,
    }),
  },
}) {}

/**
 * One rule is false, and only a second day shows it: a meter gives more than
 * its cap in all.
 */
export class Meters extends Domain.Model("Meters", {
  aggregates: [Meter],
  invariants: {
    NeverOverTheCapInAll: (meters) =>
      meters.Meter.every(
        (meter) => meter.events.reduce((sum, event) => sum + event.amount, 0) <= CAP,
      ),
  },
}) {}

export class MetersApi extends Domain.Api("MetersApi", {
  model: Meters,
  commands: ["Use"],
  views: [],
  streams: [],
  queries: [],
}) {}
