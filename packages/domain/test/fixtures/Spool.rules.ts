// Rules of a spool, in a file of their own. `Spool.model.ts` takes one under the
// other's name, and one through this file read as a namespace.

type Wound = { readonly turns: number };

/** A spool is never unwound past where it started: winding keeps it. */
export const NeverUnwound = (spool: Wound): boolean => spool.turns >= 0;

/** A spool is wound once at most: two turns break it. */
export const OneTurn = (spool: Wound): boolean => spool.turns < 2;
