import * as Combiner from "./Combiner.ts";
// effect/UndefinedOr
import { dual } from "./Function.ts";
import * as Reducer from "./Reducer.ts";

export const map = dual(2, (self, f) => (self === undefined ? undefined : f(self)));
export const match = dual(2, (self, { onDefined, onUndefined }) =>
  self === undefined ? onUndefined() : onDefined(self),
);
export const getOrThrowWith = dual(2, (self, onUndefined) => {
  if (self !== undefined) {
    return self;
  }
  throw new Error("getOrThrowWith called on undefined");
});
export const getOrThrow = (self) => {
  if (self !== undefined) {
    return self;
  }
  throw new Error("getOrThrow called on a undefined");
};
export const liftThrowable =
  (f) =>
  (...a) =>
    f(...a);
export function makeReducer(combiner) {
  return Reducer.make((self, that) => {
    if (self === undefined) return that;
    if (that === undefined) return self;
    return combiner.combine(self, that);
  }, undefined);
}
export function makeCombinerFailFast(combiner) {
  return Combiner.make((self, that) => {
    if (self === undefined || that === undefined) return undefined;
    return combiner.combine(self, that);
  });
}
export function makeReducerFailFast(reducer) {
  const combine = makeCombinerFailFast(reducer).combine;
  const initialValue = reducer.initialValue;
  return Reducer.make(combine, initialValue, (collection) => {
    let out = initialValue;
    for (const value of collection) {
      out = combine(out, value);
      if (out === undefined) return out;
    }
    return out;
  });
}
