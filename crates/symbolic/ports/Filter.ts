import * as Equal from "./Equal.ts";
// effect/Filter
import { dual } from "./Function.ts";
import * as Option from "./Option.ts";
import * as Predicate from "./Predicate.ts";
import * as Result from "./Result.ts";

//= export make
//= export makeEffect
//= export map
//= export mapFail
export const try_ = (f) => (input) => Result.succeed(f(input));
//= export fromPredicate
//= export fromPredicateOption
//= export toPredicate
//= export string
//= export equalsStrict
//= export number
//= export boolean
//= export bigint
//= export symbol
//= export date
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
//= export equals
//= export or
//= export zipWith
//= export zip
//= export andLeft
//= export andRight
//= export compose
//= export composePassthrough
//= export toOption
//= export toResult
export const instanceOf = (constructor) => (u) =>
  Internal.instanceOf(u, constructor) ? Result.succeed(u) : Result.fail(u);
