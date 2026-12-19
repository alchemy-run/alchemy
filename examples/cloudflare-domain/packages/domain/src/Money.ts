import * as Schema from "effect/Schema";

/** An amount of money in cents. */
export const Cents = Schema.Int;

/** The most one command moves: ten million dollars. */
export const MOST = 1_000_000_000;

/**
 * An amount of money a command moves: more than nothing, and no more than
 * {@link MOST}. With no most, two large deposits take a balance past
 * `Number.MAX_SAFE_INTEGER`, where JavaScript rounds and a cent goes missing:
 * `Verify.model` proves nothing of a balance that can be.
 */
export const Amount = Cents.check(Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(MOST));
