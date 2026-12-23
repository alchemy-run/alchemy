import * as Combiner from "./Combiner.ts";
import * as doNotation from "./doNotation.ts";
import * as Equal from "./Equal.ts";
import * as Equivalence from "./Equivalence.ts";
// effect/Option
import { dual, identity, constNull, constUndefined } from "./Function.ts";
import { some, none, isSome, isNone, getOrElse } from "./Option.ts";
import * as order from "./Order.ts";
import { isFunction } from "./Predicate.ts";
import * as Reducer from "./Reducer.ts";
import * as result from "./Result.ts";

export const isOption = (input) => Internal.tagged(input, "Some") || Internal.tagged(input, "None");
//= export match
//= export toRefinement
//= export fromIterable
export const getSuccess = (self) => (result.isFailure(self) ? none() : some(self.success));
export const getFailure = (self) => (result.isSuccess(self) ? none() : some(self.failure));
//= export orElse
//= export orElseSome
//= export orElseResult
export const firstSomeOf = (collection) => {
  let out = none();
  for (const next of collection) {
    out = next;
    if (isSome(out)) {
      return out;
    }
  }
  return out;
};
export const liftNullishOr =
  (f) =>
  (...a) => {
    const made = f(...a);
    return made == null ? none() : some(made);
  };
export const liftThrowable =
  (f) =>
  (...a) =>
    some(f(...a));
export const getOrThrowWith = dual(2, (self, onNone) => {
  if (isSome(self)) {
    return self.value;
  }
  throw new Error("getOrThrowWith called on a None");
});
export const getOrThrow = (self) => {
  if (isSome(self)) {
    return self.value;
  }
  throw new Error("getOrThrow called on a None");
};
//= export map
//= export as
//= export asVoid
//= export void_
//= export flatMap
//= export andThen
export const flatMapNullishOr = dual(2, (self, f) => {
  if (isNone(self)) {
    return none();
  }
  const made = f(self.value);
  return made == null ? none() : some(made);
});
//= export flatten
//= export zipRight
//= export zipLeft
//= export composeK
//= export tap
//= export product
//= export productMany
export const all = (input) => {
  if (Internal.kind(input) === "array") {
    const out = [];
    for (const o of input) {
      if (isNone(o)) {
        return none();
      }
      out.push(o.value);
    }
    return some(out);
  }
  const out = {};
  for (const key of Object.keys(input)) {
    const o = input[key];
    if (isNone(o)) {
      return none();
    }
    out[key] = o.value;
  }
  return some(out);
};
//= export zipWith
//= export reduceCompact
//= export toArray
//= export partitionMap
//= export filterMap
//= export filter
//= export makeEquivalence
//= export makeOrder
//= export lift2
//= export liftPredicate
//= export containsWith
//= export contains
//= export exists
//= export bindTo
export const let_ = doNotation.let(map);
//= export bind
//= export Do
//= export makeReducer
//= export makeCombinerFailFast
//= export makeReducerFailFast
// A generator function run to its end: each `yield*` gives what an option holds, and
// the first that holds nothing ends it.
export const gen = (...args) => Internal.gen("Option", args.length === 1 ? args[0] : args[1]);
