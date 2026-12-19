// effect/Equal
export const symbol = "~effect/Equal";
export function equals(...args) {
  if (args.length === 1) {
    return (self) => Internal.equal(self, args[0]);
  }
  return Internal.equal(args[0], args[1]);
}
export const asEquivalence = () => equals;
