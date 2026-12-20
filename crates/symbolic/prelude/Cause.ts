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
