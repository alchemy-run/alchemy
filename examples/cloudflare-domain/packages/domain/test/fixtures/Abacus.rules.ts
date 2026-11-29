// The rules of an abacus, in a file of their own. The aggregates beside this
// one list them by name, and two of them say less than the rule they stand in
// for.

type Counted = { readonly count: number };
type Step = { readonly before: Counted; readonly after: Counted };

/** A count is never below zero. */
export const ACountIsNeverNegative = (abacus: Counted): boolean => abacus.count >= 0;

/** A count never falls. */
export const ACountNeverFalls: (step: Step) => boolean = ({ before, after }) =>
  after.count >= before.count;

/** A count falls by one at most: less than `ACountNeverFalls` says. */
export const ACountFallsByOneAtMost: (step: Step) => boolean = ({ before, after }) =>
  after.count >= before.count - 1;

/** A count is never below minus one: less than `ACountIsNeverNegative` says. */
export const ACountIsNeverBelowMinusOne = (abacus: Counted): boolean => abacus.count >= -1;
