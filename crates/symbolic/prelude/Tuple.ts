import * as Combiner from "./Combiner.ts";
import * as Equivalence from "./Equivalence.ts";
// effect/Tuple
import { dual } from "./Function.ts";
import * as order from "./Order.ts";
import * as Predicate from "./Predicate.ts";
import * as Reducer from "./Reducer.ts";

export const make = (...elements) => elements;
export const get = dual(2, (self, index) => self[index]);
export const pick = dual(2, (self, indices) => indices.map((i) => self[i]));
export const omit = dual(2, (self, indices) => self.filter((_, i) => !indices.includes(i)));
export const appendElement = dual(2, (self, element) => [...self, element]);
export const appendElements = dual(2, (self, that) => [...self, ...that]);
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
export const makeEquivalence = Equivalence.Tuple;
export const makeOrder = order.Tuple;
export const isTupleOf = Predicate.isTupleOf;
export const isTupleOfAtLeast = Predicate.isTupleOfAtLeast;
export function makeCombiner(combiners) {
  return Combiner.make((self, that) => {
    const out = [];
    for (let i = 0; i < self.length; i++) {
      out.push(combiners[i].combine(self[i], that[i]));
    }
    return out;
  });
}
export function makeReducer(reducers) {
  const combine = makeCombiner(reducers).combine;
  const initialValue = [];
  for (let i = 0; i < reducers.length; i++) {
    initialValue.push(reducers[i].initialValue);
  }
  return Reducer.make(combine, initialValue);
}
