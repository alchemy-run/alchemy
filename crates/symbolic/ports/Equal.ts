// effect/Equal
//= export symbol
export function equals(...args) {
  if (args.length === 1) {
    return (self) => Internal.equal(self, args[0]);
  }
  return Internal.equal(args[0], args[1]);
}
//= export asEquivalence
// Whether something says of itself what it is the same as: what the library makes does,
// but for what is only to loop over and the errors it fails with. An effect that is not
// how one ended is not followed.
export const isEqual = (u) => {
  const kind = Internal.made(u);
  if (kind !== undefined) {
    return ![
      "Iterable",
      "Done",
      "NoSuchElementError",
      "TimeoutError",
      "IllegalArgumentError",
      "ExceededCapacityError",
      "UnknownError",
    ].includes(kind);
  }
  if (
    Internal.tagged(u, "Some") ||
    Internal.tagged(u, "None") ||
    Internal.tagged(u, "Success") ||
    Internal.tagged(u, "Failure")
  ) {
    return true;
  }
  if (Internal.isEffect(u) && Internal.serviceKey(u) === undefined) {
    return Internal.unread("whether an effect says what it is the same as");
  }
  return false;
};
