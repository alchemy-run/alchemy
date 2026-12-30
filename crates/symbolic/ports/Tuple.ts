import * as Combiner from "./Combiner.ts";
import * as Equivalence from "./Equivalence.ts";
// effect/Tuple
import { dual } from "./Function.ts";
import * as order from "./Order.ts";
import * as Predicate from "./Predicate.ts";
import * as Reducer from "./Reducer.ts";

//= export make
//= export get
export const pick = dual(2, (self, indices) => indices.map((i) => self[i]));
export const omit = dual(2, (self, indices) => self.filter((_, i) => !indices.includes(i)));
//= export appendElement
//= export appendElements
export const evolve = dual(2, (self, evolver) =>
  self.map((e, i) => (evolver[i] !== undefined ? evolver[i](e) : e)),
);
export const renameIndices = dual(2, (self, mapping) =>
  self.map((e, i) => (mapping[i] !== undefined ? self[mapping[i]] : e)),
);
export const map = dual(2, (self, lambda) => self.map((e) => lambda(e)));
export const mapPick = dual(3, (self, indices, lambda) =>
  self.map((e, i) => (indices.includes(i) ? lambda(e) : e)),
);
export const mapOmit = dual(3, (self, indices, lambda) =>
  self.map((e, i) => (indices.includes(i) ? e : lambda(e))),
);
//= export makeEquivalence
//= export makeOrder
export const isTupleOf = Predicate.isTupleOf;
export const isTupleOfAtLeast = Predicate.isTupleOfAtLeast;
//= export makeCombiner
//= export makeReducer
