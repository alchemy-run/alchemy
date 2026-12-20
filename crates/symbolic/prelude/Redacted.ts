// effect/Redacted
//
// A value kept out of what is written down. What it holds is read with `value`.
import * as Equivalence from "./Equivalence.ts";

export const isRedacted = (u) => Internal.is(u, "Redacted");
export const make = (value, options) =>
  Internal.make(
    "Redacted",
    options?.label ? { label: options.label, $held: value } : { $held: value },
  );
export const value = (self) => {
  if (!isRedacted(self)) {
    throw new Error("Unable to get redacted value");
  }
  return self.$held;
};
export const makeEquivalence = (isEquivalent) =>
  Equivalence.make((x, y) => isEquivalent(value(x), value(y)));
