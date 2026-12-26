// effect/Result, as the prover reads it: a result is `{ _tag: "Success", success }` or
// `{ _tag: "Failure", failure }`, and each function is what it means for each of the two.
import { dual } from "effect/Function";
import * as Option from "effect/Option";

export const succeed = (success) => ({ _tag: "Success", success });
export const fail = (failure) => ({ _tag: "Failure", failure });
export const isSuccess = (self) => self._tag === "Success";
export const isFailure = (self) => self._tag === "Failure";
export const fromNullishOr = dual(2, (self, onNullish) =>
  self === null || self === undefined ? fail(onNullish(self)) : succeed(self),
);
export const getSuccess = (self) =>
  self._tag === "Failure" ? Option.none() : Option.some(self.success);
export const getFailure = (self) =>
  self._tag === "Success" ? Option.none() : Option.some(self.failure);
export const match = dual(2, (self, cases) =>
  self._tag === "Failure" ? cases.onFailure(self.failure) : cases.onSuccess(self.success),
);
export const mapBoth = dual(2, (self, cases) =>
  self._tag === "Failure"
    ? fail(cases.onFailure(self.failure))
    : succeed(cases.onSuccess(self.success)),
);
export const mapError = dual(2, (self, f) =>
  self._tag === "Failure" ? fail(f(self.failure)) : self,
);
export const map = dual(2, (self, f) =>
  self._tag === "Success" ? succeed(f(self.success)) : self,
);
export const flatMap = dual(2, (self, f) =>
  self._tag === "Failure" ? fail(self.failure) : f(self.success),
);
export const orElse = dual(2, (self, that) =>
  self._tag === "Failure" ? that(self.failure) : succeed(self.success),
);
export const getOrElse = dual(2, (self, onFailure) =>
  self._tag === "Failure" ? onFailure(self.failure) : self.success,
);
export const getOrNull = (self) => (self._tag === "Failure" ? null : self.success);
export const getOrUndefined = (self) => (self._tag === "Failure" ? undefined : self.success);
export const merge = (self) => (self._tag === "Failure" ? self.failure : self.success);
export const flip = (self) =>
  self._tag === "Failure" ? succeed(self.failure) : fail(self.success);
