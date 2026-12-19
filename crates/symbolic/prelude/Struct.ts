import * as Combiner from "./Combiner.ts";
import * as Equivalence from "./Equivalence.ts";
// effect/Struct
import { dual } from "./Function.ts";
import * as order from "./Order.ts";
import * as Reducer from "./Reducer.ts";

function hasPropertyKey(keys, key) {
  return keys.some(
    (candidate) =>
      candidate === key || (typeof candidate === "number" && Internal.string(candidate) === key),
  );
}
function buildStruct(source, f) {
  let out = {};
  for (const k of Object.keys(source)) {
    const res = f(k, source[k]);
    if (res) {
      out[res[0]] = res[1];
    }
  }
  return out;
}
export const get = dual(2, (self, key) => self[key]);
export const keys = (self) => Object.keys(self);
export const pick = dual(2, (self, keys) =>
  buildStruct(self, (k, v) => (hasPropertyKey(keys, k) ? [k, v] : undefined)),
);
export const omit = dual(2, (self, keys) =>
  buildStruct(self, (k, v) => (!hasPropertyKey(keys, k) ? [k, v] : undefined)),
);
export const assign = dual(2, (self, that) => ({ ...self, ...that }));
export const evolve = dual(2, (self, e) =>
  buildStruct(self, (k, v) => [k, Internal.has(e, k) ? e[k](v) : v]),
);
export const evolveKeys = dual(2, (self, e) =>
  buildStruct(self, (k, v) => [Internal.has(e, k) ? e[k](k) : k, v]),
);
export const evolveEntries = dual(2, (self, e) =>
  buildStruct(self, (k, v) => (Internal.has(e, k) ? e[k](k, v) : [k, v])),
);
export const renameKeys = dual(2, (self, mapping) =>
  buildStruct(self, (k, v) => [Internal.has(mapping, k) ? mapping[k] : k, v]),
);
export const makeEquivalence = Equivalence.Struct;
export const makeOrder = order.Struct;
export const lambda = (f) => f;
export const map = dual(2, (self, lambda) => buildStruct(self, (k, v) => [k, lambda(v)]));
export const mapPick = dual(3, (self, keys, lambda) =>
  buildStruct(self, (k, v) => [k, hasPropertyKey(keys, k) ? lambda(v) : v]),
);
export const mapOmit = dual(3, (self, keys, lambda) =>
  buildStruct(self, (k, v) => [k, !hasPropertyKey(keys, k) ? lambda(v) : v]),
);
export function makeCombiner(combiners, options) {
  const omitKeyWhen = options?.omitKeyWhen ?? (() => false);
  return Combiner.make((self, that) => {
    let out = {};
    for (const key of Object.keys(combiners)) {
      const merge = combiners[key].combine(self[key], that[key]);
      if (omitKeyWhen(merge)) continue;
      out[key] = merge;
    }
    return out;
  });
}
export function makeReducer(reducers, options) {
  const combine = makeCombiner(reducers, options).combine;
  const omitKeyWhen = options?.omitKeyWhen ?? (() => false);
  let initialValue = {};
  for (const key of Object.keys(reducers)) {
    const iv = reducers[key].initialValue;
    if (omitKeyWhen(iv)) continue;
    initialValue[key] = iv;
  }
  return Reducer.make(combine, initialValue);
}
export function Record(keys, value) {
  let out = {};
  for (const key of keys) {
    out[key] = value;
  }
  return out;
}
