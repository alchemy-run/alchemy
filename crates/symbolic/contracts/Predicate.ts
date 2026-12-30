// effect/Predicate, as the prover reads it: whether something made carries a tag.
import { dual } from "effect/Function";

// Effect asks `"_tag" in self`, which the engine does not read: a tag that is there is
// one that is not `undefined`, and a tag asked for is never `undefined`.
export const isTagged = dual(
  2,
  (self, tag) =>
    ((typeof self === "object" && self !== null) || typeof self === "function") &&
    self._tag !== undefined &&
    self._tag === tag,
);
