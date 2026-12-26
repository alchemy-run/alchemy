import * as Cause from "./Cause.ts";
import { isSuccess, isFailure } from "./Exit.ts";
// effect/Exit
//
// How an effect ended: with a value, or with the cause it failed with.
import { dual } from "./Function.ts";
import * as Option from "./Option.ts";
import * as Result from "./Result.ts";

export const isExit = (u) => Internal.is(u, "Exit");
export const succeed = (value) => Internal.make("Exit", { _tag: "Success", value });
export const failCause = (cause) => Internal.make("Exit", { _tag: "Failure", cause });
export const fail = (e) => failCause(Cause.fail(e));
export const die = (defect) => failCause(Cause.die(defect));
export const interrupt = (fiberId) => failCause(Cause.interrupt(fiberId));
export const void_ = succeed(undefined);
export const hasFails = (self) => self._tag === "Failure" && Cause.hasFails(self.cause);
export const hasDies = (self) => self._tag === "Failure" && Cause.hasDies(self.cause);
export const hasInterrupts = (self) => self._tag === "Failure" && Cause.hasInterrupts(self.cause);
export const filterSuccess = (self) =>
  self._tag === "Success" ? Result.succeed(self) : Result.fail(self);
export const filterValue = (self) =>
  self._tag === "Success" ? Result.succeed(self.value) : Result.fail(self);
export const filterFailure = (self) =>
  self._tag === "Failure" ? Result.succeed(self) : Result.fail(self);
export const filterCause = (self) =>
  self._tag === "Failure" ? Result.succeed(self.cause) : Result.fail(self);
const passthrough = (find) => (self) => {
  if (self._tag !== "Failure") return Result.fail(self);
  const found = find(self.cause);
  return Result.isFailure(found) ? Result.fail(self) : found;
};
export const findError = passthrough(Cause.findError);
export const findDefect = passthrough(Cause.findDefect);
export const match = dual(2, (self, options) =>
  isSuccess(self) ? options.onSuccess(self.value) : options.onFailure(self.cause),
);
export const map = dual(2, (self, f) => (self._tag === "Success" ? succeed(f(self.value)) : self));
export const mapError = dual(2, (self, f) => {
  if (self._tag === "Success") return self;
  return failCause(Cause.map(self.cause, f));
});
export const mapBoth = dual(2, (self, options) => {
  if (self._tag === "Success") return succeed(options.onSuccess(self.value));
  return failCause(Cause.map(self.cause, options.onFailure));
});
export const asVoid = (self) => (self._tag === "Success" ? void_ : self);
export const asVoidAll = (exits) => {
  const failures = [];
  for (const exit of exits) {
    if (exit._tag === "Failure") {
      failures.push(...exit.cause.reasons);
    }
  }
  return failures.length === 0 ? void_ : failCause(Cause.fromReasons(failures));
};
export const getSuccess = (self) => (isSuccess(self) ? Option.some(self.value) : Option.none());
export const getCause = (self) => (isFailure(self) ? Option.some(self.cause) : Option.none());
export const findErrorOption = (self) => {
  const error = findError(self);
  return Result.isFailure(error) ? Option.none() : Option.some(error.success);
};
