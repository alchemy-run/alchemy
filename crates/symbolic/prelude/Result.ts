import * as doNotation from "./doNotation.ts";
import * as Equivalence from "./Equivalence.ts";
// effect/Result
import { dual, identity, constNull, constUndefined } from "./Function.ts";
import * as option_ from "./Option.ts";
import { isFunction } from "./Predicate.ts";
import { succeed, fail, isSuccess, isFailure } from "./Result.ts";

export const void_ = succeed(undefined);
export const failVoid = fail(undefined);
export const fromNullishOr = dual(2, (self, onNullish) =>
  self == null ? fail(onNullish(self)) : succeed(self),
);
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
export const makeEquivalence = (success, failure) =>
  Equivalence.make((x, y) =>
    isFailure(x)
      ? isFailure(y) && failure(x.failure, y.failure)
      : isSuccess(y) && success(x.success, y.success),
  );
export const mapBoth = dual(2, (self, { onFailure, onSuccess }) =>
  isFailure(self) ? fail(onFailure(self.failure)) : succeed(onSuccess(self.success)),
);
export const mapError = dual(2, (self, f) => (isFailure(self) ? fail(f(self.failure)) : self));
export const map = dual(2, (self, f) => (isSuccess(self) ? succeed(f(self.success)) : self));
export const match = dual(2, (self, { onFailure, onSuccess }) =>
  isFailure(self) ? onFailure(self.failure) : onSuccess(self.success),
);
export const liftPredicate = dual(3, (a, predicate, orFailWith) =>
  predicate(a) ? succeed(a) : fail(orFailWith(a)),
);
export const filterOrFail = dual(3, (self, predicate, orFailWith) =>
  flatMap(self, (a) => (predicate(a) ? succeed(a) : fail(orFailWith(a)))),
);
export const merge = match({ onFailure: identity, onSuccess: identity });
export const getOrElse = dual(2, (self, onFailure) =>
  isFailure(self) ? onFailure(self.failure) : self.success,
);
export const getOrNull = getOrElse(constNull);
export const getOrUndefined = getOrElse(constUndefined);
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
export const orElse = dual(2, (self, that) =>
  isFailure(self) ? that(self.failure) : succeed(self.success),
);
export const flatMap = dual(2, (self, f) =>
  isFailure(self) ? fail(self.failure) : f(self.success),
);
export const andThen = dual(2, (self, f) =>
  flatMap(self, (a) => {
    const out = isFunction(f) ? f(a) : f;
    return isResult(out) ? out : succeed(out);
  }),
);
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
export const flip = (self) => (isFailure(self) ? succeed(self.failure) : fail(self.success));
export const Do = succeed({});
export const bind = doNotation.bind(map, flatMap);
export const bindTo = doNotation.bindTo(map);
export const let_ = doNotation.let(map);
export const succeedNone = succeed(option_.none());
export const transposeOption = (self) =>
  option_.isNone(self) ? succeedNone : map(self.value, option_.some);
export const transposeMapOption = dual(2, (self, f) =>
  option_.isNone(self) ? succeedNone : map(f(self.value), option_.some),
);
export const succeedSome = (a) => succeed(option_.some(a));
export const tap = dual(2, (self, f) => {
  if (isSuccess(self)) {
    f(self.success);
  }
  return self;
});
// A generator function run to its end: each `yield*` gives what an result holds, and
// the first that holds nothing ends it.
export const gen = (...args) => Internal.gen("Result", args.length === 1 ? args[0] : args[1]);
