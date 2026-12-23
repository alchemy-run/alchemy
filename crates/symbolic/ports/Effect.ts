import * as Arr from "./Array.ts";
import * as Cause from "./Cause.ts";
import * as Context from "./Context.ts";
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
  die,
  exit,
  fnUntraced,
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
// How an effect ended, and what to do of it. A cause the engine makes holds the one reason
// the effect ended for: a failure, or a defect.
const fromExit = (exit) => (exit._tag === "Success" ? succeed(exit.value) : failCause(exit.cause));
export const failCause = (cause) => {
  if (cause.reasons.length === 0) {
    return Internal.unread("an effect that fails with a cause of no reason");
  }
  if (cause.reasons.length > 1) {
    // More than one: failures, or defects. A failure beside a defect is one too once it is
    // handled, and what is interrupted is not followed.
    if (cause.reasons.some((reason) => reason._tag === "Interrupt")) {
      return Internal.unread("an effect that is interrupted");
    }
    if (Cause.hasDies(cause) && Cause.hasFails(cause)) {
      return Internal.unread("an effect that ends with a failure and a defect at once");
    }
    return Internal.failWith(cause);
  }
  const one = cause.reasons[0];
  if (one._tag === "Fail") return fail(one.error);
  if (one._tag === "Die") return die(one.defect);
  return Internal.unread("an effect that is interrupted");
};
export const failCauseSync = (evaluate) => suspend(() => failCause(evaluate()));
const catchCauseUnary = (self, f) =>
  flatMap(exit(self), (ended) =>
    ended._tag === "Success" ? succeed(ended.value) : f(ended.cause),
  );
export const sandbox = (self) => catchCauseUnary(self, fail);
export const catchCause = dual(2, (self, f) => catchCauseUnary(self, (cause) => f(cause)));
export const catchCauseIf = dual(3, (self, predicate, f) =>
  catchCauseUnary(self, (cause) => {
    if (!predicate(cause)) {
      return failCause(cause);
    }
    return f(cause);
  }),
);
export const catchCauseFilter = dual(3, (self, filter, f) =>
  catchCauseUnary(self, (cause) => {
    const eb = filter(cause);
    return Result.isFailure(eb) ? failCause(eb.failure) : f(eb.success, cause);
  }),
);
export const catchDefect = dual(2, (self, f) => catchCauseFilter(self, Cause.findDefect, f));
export const matchCause = dual(2, (self, options) =>
  map(exit(self), (ended) =>
    ended._tag === "Success" ? options.onSuccess(ended.value) : options.onFailure(ended.cause),
  ),
);
export const matchCauseEager = matchCause;
export const matchCauseEffect = dual(2, (self, options) =>
  flatMap(exit(self), (ended) =>
    ended._tag === "Success" ? options.onSuccess(ended.value) : options.onFailure(ended.cause),
  ),
);
export const matchCauseEffectEager = matchCauseEffect;
export const tapCause = dual(2, (self, f) =>
  catchCauseUnary(self, (cause) => flatMap(f(cause), () => failCause(cause))),
);
export const tapCauseIf = dual(3, (self, predicate, f) =>
  catchCauseIf(self, predicate, (cause) => flatMap(f(cause), () => failCause(cause))),
);
export const tapCauseFilter = dual(3, (self, filter, f) =>
  catchCauseUnary(self, (cause) => {
    const kept = filter(cause);
    if (Result.isFailure(kept)) {
      return failCause(cause);
    }
    return flatMap(f(kept.success, cause), () => failCause(cause));
  }),
);
export const tapDefect = dual(2, (self, f) =>
  tapCauseFilter(self, Cause.findDefect, (defect) => f(defect)),
);
// What runs when an effect ends, whichever way it ends: the effect then ends as it did,
// unless what ran failed.
// What is done as an effect ends. Where the effect failed and what is done fails too, both
// reasons are the cause, and a failure beside a defect is a defect itself.
const electDefects = (cause) =>
  Cause.hasDies(cause) && Cause.hasFails(cause)
    ? Cause.fromReasons(
        cause.reasons.map((reason) =>
          reason._tag === "Fail" && !Cause.isDone(reason.error)
            ? Cause.makeDieReason(reason.error)
            : reason,
        ),
      )
    : cause;
export const onExit = dual(2, (self, f) =>
  flatMap(exit(self), (ended) =>
    flatMap(
      ended._tag === "Success"
        ? f(ended)
        : catchCauseUnary(f(ended), (cause) =>
            failCause(electDefects(Cause.combine(ended.cause, cause))),
          ),
      () => fromExit(ended),
    ),
  ),
);
export const onExitPrimitive = (self, f) => onExit(self, f);
export const onExitIf = dual(3, (self, predicate, f) =>
  onExit(self, (ended) => {
    if (!predicate(ended)) {
      return void_;
    }
    return f(ended);
  }),
);
export const onExitFilter = dual(3, (self, filter, f) =>
  onExit(self, (ended) => {
    const b = filter(ended);
    return Result.isFailure(b) ? void_ : f(b.success, ended);
  }),
);
export const onError = dual(2, (self, f) => onExitFilter(self, Exit.filterCause, f));
export const onErrorIf = dual(3, (self, predicate, f) =>
  onExit(self, (ended) =>
    ended._tag === "Failure" && predicate(ended.cause) ? f(ended.cause) : void_,
  ),
);
export const onErrorFilter = dual(3, (self, filter, f) =>
  onExit(self, (ended) => {
    if (ended._tag !== "Failure") {
      return void_;
    }
    const kept = filter(ended.cause);
    return Result.isFailure(kept) ? void_ : f(kept.success, ended.cause);
  }),
);
export const ensuring = dual(2, (self, finalizer) => onExit(self, () => finalizer));
export const acquireUseRelease = (acquire, use, release) =>
  flatMap(acquire, (a) =>
    onExit(
      suspend(() => use(a)),
      (ended) => release(a, ended),
    ),
  );
// What may throw is run: where it does throw, that is said, and nothing is caught.
export const try_ = (options) => sync(typeof options === "function" ? options : options.try);
export const uninterruptibleMask = (f) => suspend(() => f(identity));
export const interruptibleMask = (f) => suspend(() => f(identity));
export const fnUntracedEager = fnUntraced;
// An effect run to its end where it stands, as code that is no effect runs one.
export const runSync = (effect) => Internal.run(effect);
export const runSyncExit = (effect) => Internal.run(exit(effect));
export const catchReason = dual(first, (self, errorTag, reasonTag, f, orElse) =>
  catchIf(
    self,
    (e) =>
      Predicate.isTagged(e, errorTag) &&
      Predicate.hasProperty(e, "reason") &&
      (orElse !== undefined || Predicate.isTagged(e.reason, reasonTag)),
    (e) => {
      const reason = e.reason;
      if (Predicate.isTagged(reason, reasonTag)) return f(reason, e);
      return orElse ? orElse(reason, e) : fail(e);
    },
  ),
);
export const catchReasons = dual(first, (self, errorTag, cases, orElse) =>
  catchIf(
    self,
    (e) =>
      Predicate.isTagged(e, errorTag) &&
      Predicate.hasProperty(e, "reason") &&
      Predicate.hasProperty(e.reason, "_tag") &&
      Predicate.isString(e.reason._tag) &&
      (orElse !== undefined || Object.keys(cases).includes(e.reason._tag)),
    (e) => {
      const reason = e.reason;
      if (Object.keys(cases).includes(reason._tag)) {
        return cases[reason._tag](reason, e);
      }
      return orElse ? orElse(reason, e) : fail(e);
    },
  ),
);
export const unwrapReason = dual(2, (self, errorTag) =>
  catchFilter(
    self,
    (e) =>
      Predicate.isTagged(e, errorTag) && Predicate.hasProperty(e, "reason")
        ? Result.succeed(e.reason)
        : Result.fail(e),
    fail,
  ),
);

// What a handler runs with. A key of a context is an effect that gives what is provided
// under it: where nothing is, a reference gives the value of its own.
export const service = (key) => key;
export const serviceOption = (key) => sync(() => Internal.provided(key));
export const provideContext = dual(2, (self, context) => {
  if (!Context.isContext(context)) {
    return Internal.unread("an effect provided something that is no context");
  }
  let out = self;
  for (const [key, held] of context.$services) {
    out = Internal.providing(out, key, held);
  }
  return out;
});
// A layer is wiring, built before any handler runs: only a context is provided here.
export const provide = dual(2, (self, source) => provideContext(self, source));
export const provideServiceEffect = dual(3, (self, key, acquire) =>
  flatMap(acquire, (implementation) => Internal.providing(self, key.key, implementation)),
);

// Everything a handler runs with, as a context, and an effect run with another.
const contextOf = (services) => {
  let out = Context.empty();
  for (const [key, held] of services) {
    out = Context.addUnsafe(out, key, held);
  }
  return out;
};
export const context = () => sync(() => contextOf(Internal.services()));
export const contextWith = (f) => flatMap(context(), f);
export const updateContext = dual(2, (self, f) =>
  flatMap(context(), (before) => sync(() => Internal.runWith(self, f(before).$services))),
);
export const setContext = dual(2, (self, context) => updateContext(self, () => context));
export const updateService = dual(3, (self, key, f) =>
  updateContext(self, (services) =>
    Context.add(services, key, f(Context.getUnsafe(services, key))),
  ),
);
