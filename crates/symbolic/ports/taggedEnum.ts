// What `Data.taggedEnum()` gives besides what makes a value of each tag.
import * as Predicate from "./Predicate.ts";

export const $is = Predicate.isTagged;
export function $match(...args) {
  if (args.length === 1) {
    const cases = args[0];
    return (value) => cases[value._tag](value);
  }
  const value = args[0];
  const cases = args[1];
  return cases[value._tag](value);
}
