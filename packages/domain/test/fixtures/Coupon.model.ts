import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

/** A code a caller can only send as it is written: no example of one is given. */
export const Code = Schema.String.check(Schema.isPattern(/^C-[0-9]{4}$/)).pipe(
  Schema.brand("Code"),
);
const Note = Schema.String.check(Schema.isTrimmed(), Schema.isMinLength(3), Schema.isMaxLength(9));
const Dozens = Schema.Int.check(Schema.isMultipleOf(12), Schema.isGreaterThan(0));

export class Issued extends Domain.Event("Issued", { note: Note, worth: Dozens }) {}
export class Used extends Domain.Event("Used", {}) {}
export class Issue extends Domain.Command("Issue", {
  input: { code: Code, note: Note, worth: Dozens },
  events: [Issued],
}) {}
export class Use extends Domain.Command("Use", { input: { code: Code }, events: [Used] }) {}

/** A coupon, used as often as anyone likes. */
export class Coupon extends Domain.Aggregate("Coupon", {
  id: Code,
  state: Schema.Struct({ worth: Schema.Int, uses: Schema.Int }),
  initial: { worth: 0, uses: 0 },
  commands: [Issue, Use],
  keyOf: (command) => command.code,
  invariants: {
    IsWorthDozens: (coupon) => coupon.worth % 12 === 0,
    /** False of one used twice: each command names the same coupon. */
    UsedOnce: (coupon) => coupon.uses <= 1,
  },
  decide: {
    Issue: (coupon, { note, worth }) => (coupon.worth > 0 ? [] : [new Issued({ note, worth })]),
    Use: (coupon) => (coupon.worth > 0 ? [new Used({})] : []),
  },
  evolve: {
    Issued: (coupon, { worth }) => ({ ...coupon, worth }),
    Used: (coupon) => ({ ...coupon, uses: coupon.uses + 1 }),
  },
}) {}

export class Coupons extends Domain.Model("Coupons", {
  aggregates: [Coupon],
  sometimes: { TwoAreIssued: ({ Coupon }) => Coupon.length === 2 },
}) {}

export class CouponsApi extends Domain.Api("CouponsApi", {
  model: Coupons,
  commands: ["Issue", "Use"],
  views: [],
  streams: [],
  queries: [],
}) {}
