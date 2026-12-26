// effect/Match, as the prover reads it. A matcher is what it has matched so far: one of a
// value holds the value and, once a case takes it, what that case made of it. One of a type
// holds its cases, tried in order when it is given a value. Each piece is plain code a proof
// steps through: no list is walked but with `for`, and no field is asked with `in`, so a
// pattern's field that is there and `undefined` is one that is not there.
import { dual } from "effect/Function";
import * as Option from "effect/Option";
import * as Result from "effect/Result";

/** Each step called with what the one before gave: what `matcher.pipe(...)` does. */
const matchPiped = (start, steps) => {
  let made = start;
  for (const step of steps) made = step(made);
  return made;
};
const matchType = (select, cases, forwardArgs) => ({
  _tag: "TypeMatcher",
  select,
  cases,
  forwardArgs,
  pipe: (...steps) => matchPiped(matchType(select, cases, forwardArgs), steps),
});
const matchValue = (provided, value) => ({
  _tag: "ValueMatcher",
  provided,
  value,
  pipe: (...steps) => matchPiped(matchValue(provided, value), steps),
});
const matchAdd = (self, given) => {
  if (self._tag === "TypeMatcher") {
    return matchType(self.select, [...self.cases, given], self.forwardArgs);
  }
  if (self.value._tag === "Success") return self;
  if (given._tag === "When" && given.guard(self.provided) === true) {
    return matchValue(self.provided, Result.succeed(given.evaluate(self.provided)));
  }
  if (given._tag === "Not" && given.guard(self.provided) === false) {
    return matchValue(self.provided, Result.succeed(given.evaluate(self.provided)));
  }
  return self;
};
const matchPredicate = (pattern) => {
  if (typeof pattern === "function") return pattern;
  if (Array.isArray(pattern)) {
    const parts = [];
    for (const part of pattern) parts.push(matchPredicate(part));
    return (u) => {
      if (!Array.isArray(u) || u.length < parts.length) return false;
      let at = 0;
      for (const part of parts) {
        if (part(u[at]) === false) return false;
        at = at + 1;
      }
      return true;
    };
  }
  if (pattern !== null && typeof pattern === "object") {
    const fields = [];
    for (const key of Object.keys(pattern)) fields.push([key, matchPredicate(pattern[key])]);
    return (u) => {
      if (typeof u !== "object" || u === null) return false;
      for (const [key, part] of fields) {
        if (u[key] === undefined || part(u[key]) === false) return false;
      }
      return true;
    };
  }
  return (u) => u === pattern;
};
/** What a matcher of a type makes of what it is given. */
const matchRun = (self, args) => {
  const input = self.select(...args);
  for (const given of self.cases) {
    if (given.guard(input) === (given._tag === "When")) {
      return Result.succeed(
        self.forwardArgs ? given.evaluate(input, ...args) : given.evaluate(input),
      );
    }
  }
  return Result.fail(input);
};

export const type = () => matchType((input) => input, [], false);
export const value = (input) => matchValue(input, Result.fail(input));
export const withReturnType = () => (self) => self;
export const when = (pattern, f) => (self) =>
  matchAdd(self, { _tag: "When", guard: matchPredicate(pattern), evaluate: f });
export const not = (pattern, f) => (self) =>
  matchAdd(self, { _tag: "Not", guard: matchPredicate(pattern), evaluate: f });
/**
 * Whether what a guard makes of each pattern but the last, the case's function, is `stop`:
 * then the guard says `stop`, and otherwise the opposite.
 */
const matchSome = (patterns, u, stop) => {
  let at = 0;
  for (const pattern of patterns) {
    if (at < patterns.length - 1 && matchPredicate(pattern)(u) === stop) return stop;
    at = at + 1;
  }
  return !stop;
};
export const whenOr =
  (...args) =>
  (self) =>
    matchAdd(self, {
      _tag: "When",
      guard: (u) => matchSome(args, u, true),
      evaluate: args[args.length - 1],
    });
export const whenAnd =
  (...args) =>
  (self) =>
    matchAdd(self, {
      _tag: "When",
      guard: (u) => matchSome(args, u, false),
      evaluate: args[args.length - 1],
    });
export const discriminator =
  (field) =>
  (...pattern) => {
    const f = pattern[pattern.length - 1];
    const guard = (u) => {
      if (u === null || u === undefined) return false;
      let at = 0;
      for (const each of pattern) {
        if (at < pattern.length - 1 && each === u[field]) return true;
        at = at + 1;
      }
      return false;
    };
    return (self) => matchAdd(self, { _tag: "When", guard, evaluate: f });
  };
export const discriminators = (field) => (fields) => {
  const named = (u) => typeof u[field] === "string" || typeof u[field] === "number";
  const guard = (u) => u !== null && u !== undefined && named(u) && fields[u[field]] !== undefined;
  return (self) =>
    matchAdd(self, {
      _tag: "When",
      guard,
      evaluate: (data, ...args) => fields[data[field]](data, ...args),
    });
};
export const tag = discriminator("_tag");
export const tags = discriminators("_tag");
export const result = (self) =>
  self._tag === "ValueMatcher" ? self.value : (...args) => matchRun(self, args);
export const option = (self) => {
  if (self._tag === "ValueMatcher") {
    return self.value._tag === "Success" ? Option.some(self.value.success) : Option.none();
  }
  return (...args) => {
    const made = matchRun(self, args);
    return made._tag === "Success" ? Option.some(made.success) : Option.none();
  };
};
export const orElse = (f) => (self) => {
  if (self._tag === "ValueMatcher") {
    return self.value._tag === "Success" ? self.value.success : f(self.value.failure);
  }
  return (...args) => {
    const made = matchRun(self, args);
    if (made._tag === "Success") return made.success;
    return self.forwardArgs ? f(made.failure, ...args) : f(made.failure);
  };
};
export const exhaustive = (self) => {
  if (self._tag === "ValueMatcher") {
    if (self.value._tag === "Success") return self.value.success;
    throw new Error("effect/match/Match/exhaustive: absurd");
  }
  return (...args) => {
    const made = matchRun(self, args);
    if (made._tag === "Success") return made.success;
    throw new Error("effect/match/Match/exhaustive: absurd");
  };
};
export const discriminatorsExhaustive = (field) => (fields) => (matcher) =>
  exhaustive(discriminators(field)(fields)(matcher));
export const tagsExhaustive = discriminatorsExhaustive("_tag");
export const valueTags = dual(2, (input, fields) => tagsExhaustive(fields)(type())(input));

// What a pattern can be written with, besides a value or an object of them.
export const any = () => true;
export const defined = (u) => u !== undefined && u !== null;
export const nonEmptyString = (u) => typeof u === "string" && u.length > 0;
export const string = (u) => typeof u === "string";
export const number = (u) => typeof u === "number";
export const boolean = (u) => typeof u === "boolean";
export const bigint = (u) => typeof u === "bigint";
export const null_ = (u) => u === null;
export const undefined_ = (u) => u === undefined;
export const is =
  (...literals) =>
  (u) => {
    for (const literal of literals) if (literal === u) return true;
    return false;
  };
