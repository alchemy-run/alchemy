// effect/Number, as the prover reads it.
import { dual } from "effect/Function";

// How the library orders two numbers: what is no number comes before every number, and two
// that are each no number are the same.
const compare = (self, that) =>
  self === that
    ? 0
    : self !== self && that !== that
      ? 0
      : self !== self
        ? -1
        : that !== that
          ? 1
          : self < that
            ? -1
            : 1;

// Held to its bounds as the library holds it: the larger of it and the least, then the
// smaller of that and the most, each keeping the first of two the order calls the same.
export const clamp = dual(2, (self, options) => {
  const least =
    self === options.minimum || compare(self, options.minimum) > -1 ? self : options.minimum;
  return least === options.maximum || compare(least, options.maximum) < 1 ? least : options.maximum;
});
