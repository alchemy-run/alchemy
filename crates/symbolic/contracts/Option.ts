// effect/Option, as the prover reads it: an option is `{ _tag: "None" }` or
// `{ _tag: "Some", value }`, and each function is what it means for each of the two.
import { dual } from "effect/Function";

export const none = () => ({ _tag: "None" });
export const some = (value) => ({ _tag: "Some", value });
export const isNone = (self) => self._tag === "None";
export const isSome = (self) => self._tag === "Some";
export const fromNullishOr = (value) =>
  value === null || value === undefined ? none() : some(value);
export const match = dual(2, (self, cases) =>
  self._tag === "None" ? cases.onNone() : cases.onSome(self.value),
);
export const getOrElse = dual(2, (self, onNone) => (self._tag === "None" ? onNone() : self.value));
export const getOrNull = (self) => (self._tag === "None" ? null : self.value);
export const getOrUndefined = (self) => (self._tag === "None" ? undefined : self.value);
export const map = dual(2, (self, f) => (self._tag === "None" ? none() : some(f(self.value))));
export const flatMap = dual(2, (self, f) => (self._tag === "None" ? none() : f(self.value)));
export const filter = dual(2, (self, predicate) =>
  self._tag === "None" ? none() : predicate(self.value) ? some(self.value) : none(),
);
