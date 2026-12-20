// effect/Data
//
// `Data.Class`, `Data.TaggedClass`, `Data.Error` and `Data.TaggedError` are what a class of
// the model extends: the engine reads those where the class is declared.

// What `Data.taggedEnum()` gives: under each tag, what makes a value of that tag.
export const taggedEnum = () => Internal.module("taggedEnum");
