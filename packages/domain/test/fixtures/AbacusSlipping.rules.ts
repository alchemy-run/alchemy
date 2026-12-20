// The rules of `Abacus.rules.ts`, with one changed where it is declared: under
// the same name, a count may now fall by one.

type Counted = { readonly count: number };
type Step = { readonly before: Counted; readonly after: Counted };

/** A count is never below zero. */
export const ACountIsNeverNegative = (abacus: Counted): boolean => abacus.count >= 0;

/** A count falls by one at most. */
export const ACountNeverFalls = ({ before, after }: Step): boolean =>
  after.count >= before.count - 1;
