// Rules of a spool, in a file of their own. `Spool.model.ts` takes one under the
// other's name, and one through this file read as a namespace.

type Wound = { readonly turns: number };

/** A spool is never wound a hundred times. */
export const FewTurns = (spool: Wound): boolean => spool.turns < 100;

/** A spool is wound once at most: two turns break it. */
export const OneTurn = (spool: Wound): boolean => spool.turns < 2;
