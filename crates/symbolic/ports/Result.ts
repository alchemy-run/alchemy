import * as doNotation from "./doNotation.ts";
import * as Equivalence from "./Equivalence.ts";
// effect/Result
import { dual, identity, constNull, constUndefined } from "./Function.ts";
import * as option_ from "./Option.ts";
import { isFunction } from "./Predicate.ts";
import { succeed, fail, isSuccess, isFailure } from "./Result.ts";

export const void_ = succeed(undefined);
export const failVoid = fail(undefined);
//= export fromNullishOr
export const fromOption = dual(2, (self, onNone) =>
  option_.isNone(self) ? fail(onNone()) : succeed(self.value),
);
export const try_ = (evaluate) => {
  if (isFunction(evaluate)) {
    return succeed(evaluate());
  }
  return succeed(evaluate.try());
};
// How an effect ended is tagged as a result is, and is none.
export const isResult = (input) =>
  Internal.made(input) === undefined &&
  (Internal.tagged(input, "Success") || Internal.tagged(input, "Failure"));
export const getSuccess = (self) => (isFailure(self) ? option_.none() : option_.some(self.success));
export const getFailure = (self) => (isSuccess(self) ? option_.none() : option_.some(self.failure));
//= export makeEquivalence
//= export mapBoth
//= export mapError
//= export map
//= export match
//= export liftPredicate
//= export filterOrFail
export const merge = match({ onFailure: identity, onSuccess: identity });
//= export getOrElse
//= export getOrNull
//= export getOrUndefined
export const getOrThrowWith = dual(2, (self, onFailure) => {
  if (isSuccess(self)) {
    return self.success;
  }
  throw new Error("getOrThrowWith called on a Failure");
});
export const getOrThrow = (self) => {
  if (isSuccess(self)) {
    return self.success;
  }
  throw new Error("getOrThrow called on a Failure");
};
//= export orElse
//= export flatMap
//= export andThen
export const all = (input) => {
  if (Internal.kind(input) === "array") {
    const out = [];
    for (const e of input) {
      if (isFailure(e)) {
        return e;
      }
      out.push(e.success);
    }
    return succeed(out);
  }
  const out = {};
  for (const key of Object.keys(input)) {
    const e = input[key];
    if (isFailure(e)) {
      return e;
    }
    out[key] = e.success;
  }
  return succeed(out);
};
//= export flip
//= export Do
//= export bind
//= export bindTo
export const let_ = doNotation.let(map);
export const succeedNone = succeed(option_.none());
export const transposeOption = (self) =>
  option_.isNone(self) ? succeedNone : map(self.value, option_.some);
//= export transposeMapOption
//= export succeedSome
//= export tap
// A generator function run to its end: each `yield*` gives what an result holds, and
// the first that holds nothing ends it.
export const gen = (...args) => Internal.gen("Result", args.length === 1 ? args[0] : args[1]);
