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
export const match = dual(2, (self, { onNone, onSome }) =>
  isNone(self) ? onNone() : onSome(self.value),
);
export const toRefinement = (f) => (a) => isSome(f(a));
export const fromIterable = (collection) => {
  for (const a of collection) {
    return some(a);
  }
  return none();
};
export const getSuccess = (self) => (result.isFailure(self) ? none() : some(self.success));
export const getFailure = (self) => (result.isSuccess(self) ? none() : some(self.failure));
export const orElse = dual(2, (self, that) => (isNone(self) ? that() : self));
export const orElseSome = dual(2, (self, onNone) => (isNone(self) ? some(onNone()) : self));
export const orElseResult = dual(2, (self, that) =>
  isNone(self) ? map(that(), result.succeed) : map(self, result.fail),
);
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
export const map = dual(2, (self, f) => (isNone(self) ? none() : some(f(self.value))));
export const as = dual(2, (self, b) => map(self, () => b));
export const asVoid = as(undefined);
export const void_ = some(undefined);
export const flatMap = dual(2, (self, f) => (isNone(self) ? none() : f(self.value)));
export const andThen = dual(2, (self, f) =>
  flatMap(self, (a) => {
    const b = isFunction(f) ? f(a) : f;
    return isOption(b) ? b : some(b);
  }),
);
export const flatMapNullishOr = dual(2, (self, f) => {
  if (isNone(self)) {
    return none();
  }
  const made = f(self.value);
  return made == null ? none() : some(made);
});
export const flatten = flatMap(identity);
export const zipRight = dual(2, (self, that) => flatMap(self, () => that));
export const zipLeft = dual(2, (self, that) => tap(self, () => that));
export const composeK = dual(2, (afb, bfc) => (a) => flatMap(afb(a), bfc));
export const tap = dual(2, (self, f) => flatMap(self, (a) => map(f(a), () => a)));
export const product = dual(2, (self, that) =>
  isSome(self) && isSome(that) ? some([self.value, that.value]) : none(),
);
export const productMany = dual(2, (self, collection) => {
  if (isNone(self)) {
    return none();
  }
  const out = [self.value];
  for (const o of collection) {
    if (isNone(o)) {
      return none();
    }
    out.push(o.value);
  }
  return some(out);
});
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
export const zipWith = dual(3, (self, that, f) => map(product(self, that), ([a, b]) => f(a, b)));
export const reduceCompact = dual(3, (self, b, f) => {
  let out = b;
  for (const oa of self) {
    if (isSome(oa)) {
      out = f(out, oa.value);
    }
  }
  return out;
});
export const toArray = (self) => (isNone(self) ? [] : [self.value]);
export const partitionMap = dual(2, (self, f) => {
  if (isNone(self)) {
    return [none(), none()];
  }
  const e = f(self.value);
  return result.isFailure(e) ? [none(), some(e.failure)] : [some(e.success), none()];
});
export const filterMap = dual(2, (self, f) => {
  if (isNone(self)) {
    return none();
  }
  const next = f(self.value);
  return result.isSuccess(next) ? some(next.success) : none();
});
export const filter = dual(2, (self, predicate) =>
  isNone(self) ? none() : predicate(self.value) ? some(self.value) : none(),
);
export const makeEquivalence = (isEquivalent) =>
  Equivalence.make((x, y) =>
    isNone(x) ? isNone(y) : isNone(y) ? false : isEquivalent(x.value, y.value),
  );
export const makeOrder = (O) =>
  order.make((self, that) => (isSome(self) ? (isSome(that) ? O(self.value, that.value) : 1) : -1));
export const lift2 = (f) => dual(2, (self, that) => zipWith(self, that, f));
export const liftPredicate = dual(2, (b, predicate) => (predicate(b) ? some(b) : none()));
export const containsWith = (isEquivalent) =>
  dual(2, (self, a) => (isNone(self) ? false : isEquivalent(self.value, a)));
export const contains = containsWith(Equal.asEquivalence());
export const exists = dual(2, (self, refinement) =>
  isNone(self) ? false : refinement(self.value),
);
export const bindTo = doNotation.bindTo(map);
export const let_ = doNotation.let(map);
export const bind = doNotation.bind(map, flatMap);
export const Do = some({});
export function makeReducer(combiner) {
  return Reducer.make((self, that) => {
    if (isNone(self)) return that;
    if (isNone(that)) return self;
    return some(combiner.combine(self.value, that.value));
  }, none());
}
export function makeCombinerFailFast(combiner) {
  return Combiner.make((self, that) => {
    if (isNone(self) || isNone(that)) return none();
    return some(combiner.combine(self.value, that.value));
  });
}
export function makeReducerFailFast(reducer) {
  const combine = makeCombinerFailFast(reducer).combine;
  const initialValue = some(reducer.initialValue);
  return Reducer.make(combine, initialValue, (collection) => {
    let out = initialValue;
    for (const value of collection) {
      out = combine(out, value);
      if (isNone(out)) return out;
    }
    return out;
  });
}
// A generator function run to its end: each `yield*` gives what an option holds, and
// the first that holds nothing ends it.
export const gen = (...args) => Internal.gen("Option", args.length === 1 ? args[0] : args[1]);
