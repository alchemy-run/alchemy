import * as Arr from "./Array.ts";
import * as doNotation from "./doNotation.ts";
import {
  map,
  flatMap,
  succeed,
  fail,
  sync,
  result,
  all,
  forEach,
  catch as catch_,
  void as void_,
} from "./Effect.ts";
// effect/Effect
//
// What the engine runs itself (`map`, `flatMap`, `result`, `all`, `forEach`, `catch` and
// the like) is not written here: the rest is, in terms of those.
import { dual, identity } from "./Function.ts";
import * as Option from "./Option.ts";
import * as Predicate from "./Predicate.ts";
import * as Result from "./Result.ts";

const first = (args) => isEffect(args[0]);
const second = (args) => isEffect(args[1]);
const listed = (args) => Arr.isArray(args[0]);
// What `Effect.fromOption` and the like fail with where there is nothing.
const noSuchElement = () => ({ _tag: "NoSuchElementError" });

export const isEffect = (u) => Internal.isEffect(u);
export const suspend = (f) => flatMap(void_, () => f());
export const failSync = (error) => suspend(() => fail(error()));
export const undefined_ = succeed(undefined);
export const succeedNone = succeed(Option.none());
export const succeedSome = (a) => succeed(Option.some(a));
export const asSome = (self) => map(self, Option.some);
export const flatten = (self) => flatMap(self, identity);
// Nothing else runs between two things a handler does: giving way to it changes nothing.
export const yieldNow = succeed(undefined);
export const yieldNowWith = () => succeed(undefined);
export const zipWith = dual(second, (self, that, f) =>
  flatMap(self, (a) => map(that, (a2) => f(a, a2))),
);
export const zip = dual(second, (self, that) => zipWith(self, that, (a, a2) => [a, a2]));
export const when = dual(2, (self, condition) =>
  flatMap(condition, (pass) => (pass ? asSome(self) : succeedNone)),
);
export const filterOrElse = dual(3, (self, predicate, orElse) =>
  flatMap(self, (a) => (predicate(a) ? succeed(a) : orElse(a))),
);
export const matchEffect = dual(2, (self, options) =>
  flatMap(result(self), (r) =>
    Result.isFailure(r) ? options.onFailure(r.failure) : options.onSuccess(r.success),
  ),
);
export const match = dual(2, (self, options) =>
  map(result(self), (r) =>
    Result.isFailure(r) ? options.onFailure(r.failure) : options.onSuccess(r.success),
  ),
);
export const matchEager = match;
export const flip = (self) => matchEffect(self, { onFailure: succeed, onSuccess: fail });
export const mapBoth = dual(2, (self, options) =>
  matchEffect(self, {
    onFailure: (e) => fail(options.onFailure(e)),
    onSuccess: (a) => succeed(options.onSuccess(a)),
  }),
);
export const mapBothEager = mapBoth;
export const mapEager = dual(2, (self, f) => map(self, f));
export const flatMapEager = dual(2, (self, f) => flatMap(self, f));
export const mapErrorEager = dual(2, (self, f) =>
  matchEffect(self, { onFailure: (e) => fail(f(e)), onSuccess: succeed }),
);
export const catchEager = dual(2, (self, f) => catch_(self, f));
export const option = (self) =>
  match(self, { onFailure: () => Option.none(), onSuccess: Option.some });
export const isSuccess = (self) => match(self, { onFailure: () => false, onSuccess: () => true });
export const isFailure = (self) => match(self, { onFailure: () => true, onSuccess: () => false });
export const ignoreCause = dual(first, (self) =>
  match(self, { onFailure: () => undefined, onSuccess: () => undefined }),
);
export const tapError = dual(2, (self, f) =>
  matchEffect(self, { onFailure: (e) => flatMap(f(e), () => fail(e)), onSuccess: succeed }),
);
export const tapErrorTag = dual(3, (self, k, f) => {
  const predicate = Arr.isArray(k)
    ? (e) => Predicate.hasProperty(e, "_tag") && k.includes(e._tag)
    : (e) => Predicate.isTagged(e, k);
  return tapError(self, (error) => (predicate(error) ? f(error) : void_));
});
export const catchIf = dual(first, (self, predicate, f, orElse) =>
  matchEffect(self, {
    onFailure: (e) => (predicate(e) ? f(e) : orElse ? orElse(e) : fail(e)),
    onSuccess: succeed,
  }),
);
export const catchFilter = dual(first, (self, filter, f, orElse) =>
  matchEffect(self, {
    onFailure: (e) => {
      const kept = filter(e);
      if (Result.isFailure(kept)) {
        return orElse ? orElse(kept.failure) : fail(e);
      }
      return f(kept.success);
    },
    onSuccess: succeed,
  }),
);
export const catchTags = dual(first, (self, cases, orElse) =>
  catchFilter(
    self,
    (e) =>
      Predicate.hasProperty(e, "_tag") &&
      Predicate.isString(e._tag) &&
      Object.keys(cases).includes(e._tag)
        ? Result.succeed(e)
        : Result.fail(e),
    (e) => cases[e._tag](e),
    orElse,
  ),
);
export const fromOption = dual(
  (args) => args.length >= 2 || Option.isOption(args[0]),
  (option, onNone) =>
    Option.isNone(option)
      ? onNone
        ? failSync(onNone)
        : fail(noSuchElement())
      : succeed(option.value),
);
export const fromNullishOr = (value) => (value == null ? fail(noSuchElement()) : succeed(value));
export const transposeOption = (self) =>
  Option.isNone(self) ? succeedNone : map(self.value, Option.some);
export const head = (self) =>
  flatMap(self, (elements) => {
    const list = Arr.fromIterable(elements);
    return list.length === 0 ? fail(noSuchElement()) : succeed(list[0]);
  });
export const filterMapOrElse = dual(3, (self, filter, orElse) =>
  flatMap(self, (a) => {
    const kept = filter(a);
    return Result.isFailure(kept) ? orElse(kept.failure) : succeed(kept.success);
  }),
);
export const filterMapOrFail = dual(first, (self, filter, orFailWith) =>
  filterMapOrElse(
    self,
    filter,
    orFailWith ? (x) => fail(orFailWith(x)) : () => fail(noSuchElement()),
  ),
);
export const catchNoSuchElement = (self) =>
  matchEffect(self, {
    onFailure: (error) =>
      Predicate.isTagged(error, "NoSuchElementError") ? succeedNone : fail(error),
    onSuccess: succeedSome,
  });
export const filter = dual(listed, (elements, predicate) =>
  map(
    forEach(elements, (a, i) => {
      const kept = predicate(a, i);
      if (typeof kept === "boolean") {
        return succeed(kept ? Option.some(a) : Option.none());
      }
      return map(kept, (keep) => (keep ? Option.some(a) : Option.none()));
    }),
    Arr.getSomes,
  ),
);
export const filterMap = dual(listed, (elements, filter) =>
  suspend(() => succeed(Arr.filterMap(elements, filter))),
);
export const filterMapEffect = dual(listed, (elements, filter) =>
  map(
    forEach(elements, (a) => filter(a)),
    Arr.getSuccesses,
  ),
);
export const partition = dual(listed, (elements, f) =>
  map(
    forEach(elements, (a, i) => result(f(a, i))),
    (results) => Arr.partition(results, identity),
  ),
);
export const validate = dual(listed, (elements, f, options) =>
  flatMap(partition(elements, f), ([passes, fails]) => {
    if (fails.length > 0) {
      return fail(fails);
    }
    return options?.discard ? void_ : succeed(passes);
  }),
);
export const reduce = dual(3, (elements, zero, f) =>
  Arr.fromIterable(elements).reduce(
    (state, a, i) => flatMap(state, (held) => f(held, a, i)),
    sync(zero),
  ),
);
export const replicate = dual(2, (self, n) => {
  const out = [];
  for (let i = 0; i < n; i++) {
    out.push(self);
  }
  return out;
});
export const replicateEffect = dual(first, (self, n) => all(replicate(self, n)));
export const firstSuccessOf = (effects) => {
  const list = Arr.fromIterable(effects);
  if (list.length === 0) {
    throw new Error("Received an empty collection of effects");
  }
  return list.slice(1).reduce((current, next) => catch_(current, () => next), list[0]);
};
export const findFirst = dual(listed, (elements, predicate) =>
  elements.reduce(
    (found, a, i) =>
      flatMap(found, (held) =>
        Option.isSome(held)
          ? succeed(held)
          : map(predicate(a, i), (keep) => (keep ? Option.some(a) : Option.none())),
      ),
    succeedNone,
  ),
);
export const findFirstFilter = dual(listed, (elements, filter) =>
  elements.reduce(
    (found, a, i) =>
      flatMap(found, (held) =>
        Option.isSome(held)
          ? succeed(held)
          : map(filter(a, i), (kept) =>
              Result.isSuccess(kept) ? Option.some(kept.success) : Option.none(),
            ),
      ),
    succeedNone,
  ),
);
export const Do = succeed({});
export const bind = doNotation.bind(map, flatMap);
export const bindTo = doNotation.bindTo(map);
export const let_ = doNotation.let(map);
// What only whoever watches sees changes nothing a handler decides: a span, an
// annotation of a log, how long a wait was.
const watched = dual(first, (self) => self);
export const withSpan = watched;
export const annotateSpans = watched;
export const annotateLogs = watched;
export const withLogSpan = watched;
export const withTracerEnabled = watched;
export const withTracerTiming = watched;
export const delay = watched;
const logged = () => succeed(undefined);
export const logTrace = logged;
export const logFatal = logged;
export const logWithLevel = () => logged;
// A handler is not interrupted part way: it runs whole, or not at all.
export const interruptible = identity;
export const uninterruptible = identity;
export const satisfiesSuccessType = () => identity;
export const satisfiesErrorType = () => identity;
export const satisfiesServicesType = () => identity;
