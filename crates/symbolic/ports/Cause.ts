// effect/Cause
//
// Why an effect failed: each reason it holds is a failure the effect gave, a defect, or
// an interruption. The engine follows failures: an effect that dies or is interrupted is
// not run, so a cause the engine itself makes holds failures only.
import { dual } from "./Function.ts";
import * as Option from "./Option.ts";
import * as Result from "./Result.ts";

const reason = (fields) => Internal.make("Reason", fields);
export const isCause = (self) => Internal.is(self, "Cause");
export const isReason = (self) => Internal.is(self, "Reason");
export const isFailReason = (self) => self._tag === "Fail";
export const isDieReason = (self) => self._tag === "Die";
export const isInterruptReason = (self) => self._tag === "Interrupt";
export const fromReasons = (reasons) => Internal.make("Cause", { reasons: [...reasons] });
export const empty = fromReasons([]);
export const makeFailReason = (error) => reason({ _tag: "Fail", error });
export const makeDieReason = (defect) => reason({ _tag: "Die", defect });
export const makeInterruptReason = (fiberId) => reason({ _tag: "Interrupt", fiberId });
export const fail = (error) => fromReasons([makeFailReason(error)]);
export const die = (defect) => fromReasons([makeDieReason(defect)]);
export const interrupt = (fiberId) => fromReasons([makeInterruptReason(fiberId)]);
export const hasInterruptsOnly = (self) =>
  self.reasons.length > 0 && self.reasons.every(isInterruptReason);
export const map = dual(2, (self, f) => {
  if (!self.reasons.some(isFailReason)) {
    return self;
  }
  return fromReasons(
    self.reasons.map((failure) =>
      isFailReason(failure) ? makeFailReason(f(failure.error)) : failure,
    ),
  );
});
export const combine = dual(2, (self, that) => {
  if (self.reasons.length === 0) {
    return that;
  } else if (that.reasons.length === 0) {
    return self;
  }
  const reasons = [...self.reasons];
  for (const next of that.reasons) {
    if (!reasons.some((previous) => Internal.equal(previous, next))) {
      reasons.push(next);
    }
  }
  return reasons.length === self.reasons.length ? self : fromReasons(reasons);
});
export const squash = (self) => {
  for (const one of self.reasons) {
    if (one._tag === "Fail") return one.error;
  }
  for (const one of self.reasons) {
    if (one._tag === "Die") return one.defect;
  }
  return Internal.unread(
    "Cause.squash of a cause with no failure and no defect: the error it makes",
  );
};
export const hasFails = (self) => self.reasons.some(isFailReason);
export const findFail = (self) => {
  const found = self.reasons.find(isFailReason);
  return found ? Result.succeed(found) : Result.fail(self);
};
export const findError = (self) => {
  for (const one of self.reasons) {
    if (one._tag === "Fail") {
      return Result.succeed(one.error);
    }
  }
  return Result.fail(self);
};
export const findErrorOption = (self) => {
  const found = findError(self);
  return Result.isFailure(found) ? Option.none() : Option.some(found.success);
};
export const hasDies = (self) => self.reasons.some(isDieReason);
export const findDie = (self) => {
  const found = self.reasons.find(isDieReason);
  return found ? Result.succeed(found) : Result.fail(self);
};
export const findDefect = (self) => {
  const found = self.reasons.find(isDieReason);
  return found ? Result.succeed(found.defect) : Result.fail(self);
};
export const hasInterrupts = (self) => self.reasons.some(isInterruptReason);
export const findInterrupt = (self) => {
  const found = self.reasons.find(isInterruptReason);
  return found ? Result.succeed(found) : Result.fail(self);
};

// The errors the library itself fails with. Each is a class: made with `new`, and an
// effect that fails with itself where it is yielded.
const errorClass = (tag, make) =>
  Internal.callable((...args) => Internal.make(tag, { _tag: tag, name: tag, ...make(...args) }), {
    $class: true,
  });
export const NoSuchElementError = errorClass("NoSuchElementError", (message) => ({ message }));
export const isNoSuchElementError = (u) => Internal.is(u, "NoSuchElementError");
export const TimeoutError = errorClass("TimeoutError", (message) => ({ message }));
export const isTimeoutError = (u) => Internal.is(u, "TimeoutError");
export const IllegalArgumentError = errorClass("IllegalArgumentError", (message) => ({ message }));
export const isIllegalArgumentError = (u) => Internal.is(u, "IllegalArgumentError");
export const ExceededCapacityError = errorClass("ExceededCapacityError", (message) => ({
  message,
}));
export const isExceededCapacityError = (u) => Internal.is(u, "ExceededCapacityError");
export const UnknownError = errorClass("UnknownError", (cause, message) => ({ message, cause }));
export const isUnknownError = (u) => Internal.is(u, "UnknownError");
// What runs an effect that waits where it cannot wait fails with one: the engine runs none.
export const isAsyncFiberError = (u) => Internal.is(u, "AsyncFiberError");
// What ends something that gives values one after another, with the value it ends with.
export const Done = (value) => Internal.make("Done", { _tag: "Done", value });
export const isDone = (u) => Internal.is(u, "Done");
export const done = (value) => Internal.ended(fail(Done(value)));
