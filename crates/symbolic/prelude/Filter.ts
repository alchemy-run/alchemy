import * as Equal from "./Equal.ts";
// effect/Filter
import { dual } from "./Function.ts";
import * as Option from "./Option.ts";
import * as Predicate from "./Predicate.ts";
import * as Result from "./Result.ts";

export const make = (f) => f;
export const makeEffect = (f) => f;
export const map = dual(2, (self, f) => (input) => Result.map(self(input), f));
export const mapFail = dual(2, (self, f) => (input) => Result.mapError(self(input), f));
export const try_ = (f) => (input) => Result.succeed(f(input));
export const fromPredicate = (predicate) => (input) =>
  predicate(input) ? Result.succeed(input) : Result.fail(input);
export const fromPredicateOption = (predicate) => (input) => {
  const o = predicate(input);
  return o._tag === "None" ? Result.fail(input) : Result.succeed(o.value);
};
export const toPredicate = (self) => (input) => !Result.isFailure(self(input));
export const string = fromPredicate(Predicate.isString);
export const equalsStrict = (value) => (u) =>
  u === value ? Result.succeed(value) : Result.fail(u);
export const number = fromPredicate(Predicate.isNumber);
export const boolean = fromPredicate(Predicate.isBoolean);
export const bigint = fromPredicate(Predicate.isBigInt);
export const symbol = fromPredicate(Predicate.isSymbol);
export const date = fromPredicate(Predicate.isDate);
const taggedImpl = (tag) => (input) =>
  Predicate.isTagged(input, tag) ? Result.succeed(input) : Result.fail(input);
export const tagged = (...args) => (args.length === 0 ? taggedImpl : taggedImpl(args[0]));
const reasonImpl = (tag, reasonTag) => (input) => {
  if (
    Predicate.isTagged(input, tag) &&
    Predicate.hasProperty(input, "reason") &&
    Predicate.isTagged(input.reason, reasonTag)
  ) {
    return Result.succeed(input.reason);
  }
  return Result.fail(input);
};
export const reason = (...args) => (args.length === 0 ? reasonImpl : reasonImpl(args[0], args[1]));
export const equals = (value) => (u) =>
  Equal.equals(u, value) ? Result.succeed(value) : Result.fail(u);
export const or = dual(2, (self, that) => (input) => {
  const selfResult = self(input);
  return Result.isSuccess(selfResult) ? selfResult : that(input);
});
export const zipWith = dual(3, (left, right, f) => (input) => {
  const leftResult = left(input);
  if (Result.isFailure(leftResult)) return leftResult;
  const rightResult = right(input);
  if (Result.isFailure(rightResult)) return rightResult;
  return Result.succeed(f(leftResult.success, rightResult.success));
});
export const zip = dual(2, (left, right) =>
  zipWith(left, right, (leftResult, rightResult) => [leftResult, rightResult]),
);
export const andLeft = dual(2, (left, right) => zipWith(left, right, (leftResult) => leftResult));
export const andRight = dual(2, (left, right) =>
  zipWith(left, right, (_, rightResult) => rightResult),
);
export const compose = dual(2, (left, right) => (input) => {
  const leftOut = left(input);
  if (Result.isFailure(leftOut)) return leftOut;
  return right(leftOut.success);
});
export const composePassthrough = dual(2, (left, right) => (input) => {
  const leftOut = left(input);
  if (Result.isFailure(leftOut)) return Result.fail(input);
  const rightOut = right(leftOut.success);
  if (Result.isFailure(rightOut)) return Result.fail(input);
  return rightOut;
});
export const toOption = (self) => (input) => {
  const result = self(input);
  return Result.isFailure(result) ? Option.none() : Option.some(result.success);
};
export const toResult = (self) => (input) => {
  const result = self(input);
  return Result.isFailure(result) ? Result.fail(result.failure) : Result.succeed(result.success);
};
