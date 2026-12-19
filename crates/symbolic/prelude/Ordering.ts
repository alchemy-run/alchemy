// effect/Ordering
import { dual } from "./Function.ts";
import * as Reducer_ from "./Reducer.ts";

export const reverse = (o) => (o === -1 ? 1 : o === 1 ? -1 : 0);
export const match = dual(2, (self, { onEqual, onGreaterThan, onLessThan }) =>
  self === -1 ? onLessThan() : self === 0 ? onEqual() : onGreaterThan(),
);
export const Reducer = Reducer_.make(
  (self, that) => (self !== 0 ? self : that),
  0,
  (collection) => {
    let ordering = 0;
    for (const next of collection) {
      ordering = next;
      if (ordering !== 0) {
        return ordering;
      }
    }
    return ordering;
  },
);
