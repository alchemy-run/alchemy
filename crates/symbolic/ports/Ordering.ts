// effect/Ordering
import { dual } from "./Function.ts";
import * as Reducer_ from "./Reducer.ts";

//= export reverse
//= export match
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
