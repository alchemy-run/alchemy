// effect/Match
import { dual, identity } from "./Function.ts";
import * as Option from "./Option.ts";
import * as Predicate from "./Predicate.ts";
import * as Result from "./Result.ts";

// A matcher is what it has matched so far: one of a value holds the value and what a case
// made of it, and one of a type holds its cases, to be tried when it is given a value.
const makeTypeMatcher = (select, cases, forwardArgs) => ({
  _tag: "TypeMatcher",
  select,
  cases,
  forwardArgs,
});
const makeValueMatcher = (provided, value) => ({ _tag: "ValueMatcher", provided, value });
const add = (self, _case) => {
  if (self._tag === "TypeMatcher") {
    return makeTypeMatcher(self.select, [...self.cases, _case], self.forwardArgs);
  }
  if (Result.isSuccess(self.value)) {
    return self;
  }
  if (_case._tag === "When" && _case.guard(self.provided) === true) {
    return makeValueMatcher(self.provided, Result.succeed(_case.evaluate(self.provided)));
  } else if (_case._tag === "Not" && _case.guard(self.provided) === false) {
    return makeValueMatcher(self.provided, Result.succeed(_case.evaluate(self.provided)));
  }
  return self;
};
const makeWhen = (guard, evaluate) => ({ _tag: "When", guard, evaluate });
const makeNot = (guard, evaluate) => ({ _tag: "Not", guard, evaluate });
const matches = (_case, input) => _case.guard(input) === (_case._tag === "When");
const makePredicate = (pattern) => {
  if (typeof pattern === "function") {
    return pattern;
  } else if (Internal.kind(pattern) === "array") {
    const predicates = pattern.map((part) => makePredicate(part));
    const len = predicates.length;
    return (u) => {
      if (Internal.kind(u) !== "array" || u.length < len) {
        return false;
      }
      for (let i = 0; i < len; i++) {
        if (predicates[i](u[i]) === false) {
          return false;
        }
      }
      return true;
    };
  } else if (pattern !== null && typeof pattern === "object") {
    const keysAndPredicates = Object.keys(pattern).map((key) => [key, makePredicate(pattern[key])]);
    const len = keysAndPredicates.length;
    return (u) => {
      if (typeof u !== "object" || u === null) {
        return false;
      }
      for (let i = 0; i < len; i++) {
        const [key, predicate] = keysAndPredicates[i];
        if (!Internal.in(u, key) || predicate(u[key]) === false) {
          return false;
        }
      }
      return true;
    };
  }
  return (u) => u === pattern;
};
const makeOrPredicate = (patterns) => {
  const predicates = patterns.map((pattern) => makePredicate(pattern));
  return (u) => predicates.some((predicate) => predicate(u) === true);
};
const makeAndPredicate = (patterns) => {
  const predicates = patterns.map((pattern) => makePredicate(pattern));
  return (u) => predicates.every((predicate) => predicate(u) !== false);
};
export const type = () => makeTypeMatcher(identity, [], false);
export const fn = (select) => makeTypeMatcher(select, [], true);
export const value = (i) => makeValueMatcher(i, Result.fail(i));
export const valueTags = dual(2, (input, fields) => {
  const match = tagsExhaustive(fields)(type());
  return match(input);
});
export const typeTags = () => (fields) => {
  const match = tagsExhaustive(fields)(type());
  return (input) => match(input);
};
export const withReturnType = () => (self) => self;
export const when = (pattern, f) => (self) => add(self, makeWhen(makePredicate(pattern), f));
export const whenFilter = (filter, f) => (self) =>
  add(
    self,
    makeWhen(
      (input) => !Result.isFailure(filter(input)),
      (input, ...args) => {
        const result = filter(input);
        if (Result.isFailure(result)) {
          throw new Error("effect/Match/whenFilter: input did not match the filter");
        }
        return f(result.success, ...args);
      },
    ),
  );
export const whenOr =
  (...args) =>
  (self) =>
    add(self, makeWhen(makeOrPredicate(args.slice(0, -1)), args[args.length - 1]));
export const whenAnd =
  (...args) =>
  (self) =>
    add(self, makeWhen(makeAndPredicate(args.slice(0, -1)), args[args.length - 1]));
export const discriminator =
  (field) =>
  (...pattern) => {
    const f = pattern[pattern.length - 1];
    const values = pattern.slice(0, -1);
    const pred = (_) =>
      _ != null && values.some((value) => Internal.strict(value, Internal.read(_, field)));
    return (self) => add(self, makeWhen(pred, f));
  };
export const discriminatorStartsWith = (field) => (pattern, f) => {
  const pred = (_) => {
    if (_ == null) return false;
    const held = Internal.read(_, field);
    return typeof held === "string" && held.startsWith(pattern);
  };
  return (self) => add(self, makeWhen(pred, f));
};
export const discriminators = (field) => (fields) => {
  const key = (arg) => Internal.read(arg, field);
  const named = (arg) => typeof key(arg) === "string" || typeof key(arg) === "number";
  const predicate = makeWhen(
    (arg) =>
      arg != null && named(arg) && Internal.has(fields, key(arg)) && fields[key(arg)] !== undefined,
    (data, ...args) => fields[key(data)](data, ...args),
  );
  return (self) => add(self, predicate);
};
export const discriminatorsExhaustive = (field) => (fields) => {
  const addCases = discriminators(field)(fields);
  return (matcher) => exhaustive(addCases(matcher));
};
export const tag = discriminator("_tag");
export const tagStartsWith = discriminatorStartsWith("_tag");
export const tags = discriminators("_tag");
export const tagsExhaustive = discriminatorsExhaustive("_tag");
export const literals = (fields) => {
  const predicate = makeWhen(
    (arg) =>
      (typeof arg === "string" || typeof arg === "number") &&
      Internal.has(fields, arg) &&
      fields[arg] !== undefined,
    (data, ...args) => fields[data](data, ...args),
  );
  return (self) => add(self, predicate);
};
export const literalsExhaustive = (fields) => {
  const addCases = literals(fields);
  return (matcher) => exhaustive(addCases(matcher));
};
export const not = (pattern, f) => (self) => add(self, makeNot(makePredicate(pattern), f));
export const nonEmptyString = (u) => typeof u === "string" && u.length > 0;
export const is =
  (...literals) =>
  (u) =>
    literals.some((literal) => Internal.strict(u, literal));
export const string = Predicate.isString;
export const number = Predicate.isNumber;
export const any = () => true;
export const defined = (u) => u !== undefined && u !== null;
export const boolean = Predicate.isBoolean;
export const undefined_ = Predicate.isUndefined;
export const null_ = Predicate.isNull;
export const bigint = Predicate.isBigInt;
export const symbol = Predicate.isSymbol;
export const date = Predicate.isDate;
export const record = Predicate.isObject;
export const instanceOf = (constructor) => (u) => Internal.instanceOf(u, constructor);
export const instanceOfUnsafe = instanceOf;
export const orElse = (f) => (self) => {
  const toResult = result(self);
  if (Result.isResult(toResult)) {
    return toResult._tag === "Success" ? toResult.success : f(toResult.failure);
  }
  const forwardArgs = self.forwardArgs;
  return (...args) => {
    const a = toResult(...args);
    return Result.isSuccess(a) ? a.success : forwardArgs ? f(a.failure, ...args) : f(a.failure);
  };
};
export const orElseAbsurd = (self) =>
  orElse(() => {
    throw new Error("effect/Match/orElseAbsurd: absurd");
  })(self);
export const result = (self) => {
  if (self._tag === "ValueMatcher") {
    return self.value;
  }
  const forwardArgs = self.forwardArgs;
  return (...args) => {
    const input = self.select(...args);
    for (const _case of self.cases) {
      if (matches(_case, input)) {
        return Result.succeed(forwardArgs ? _case.evaluate(input, ...args) : _case.evaluate(input));
      }
    }
    return Result.fail(input);
  };
};
export const option = (self) => {
  const toResult = result(self);
  if (Result.isResult(toResult)) {
    return Result.isSuccess(toResult) ? Option.some(toResult.success) : Option.none();
  }
  return (...args) => {
    const made = toResult(...args);
    return Result.isSuccess(made) ? Option.some(made.success) : Option.none();
  };
};
export const exhaustive = (self) => {
  const toResult = result(self);
  if (Result.isResult(toResult)) {
    if (Result.isSuccess(toResult)) {
      return toResult.success;
    }
    throw new Error("effect/match/Match/exhaustive: absurd");
  }
  return (...args) => {
    const made = toResult(...args);
    if (Result.isSuccess(made)) {
      return made.success;
    }
    throw new Error("effect/match/Match/exhaustive: absurd");
  };
};
