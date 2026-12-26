// The rules of an abacus, in a file of their own: `Abacus.model.ts` lists them by name.

type Counted = { readonly count: number };
type Step = { readonly before: Counted; readonly after: Counted };

/** A count is never below zero. */
export const ACountIsNeverNegative = (abacus: Counted): boolean => abacus.count >= 0;

/** A count never falls. */
export const ACountNeverFalls = ({ before, after }: Step): boolean => after.count >= before.count;
