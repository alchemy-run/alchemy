import * as Combiner from "./Combiner.ts";
// effect/UndefinedOr
import { dual } from "./Function.ts";
import * as Reducer from "./Reducer.ts";

//= export map
//= export match
export const getOrThrowWith = dual(2, (self, onUndefined) => {
  if (self !== undefined) {
    return self;
  }
  throw new Error("getOrThrowWith called on undefined");
});
export const getOrThrow = (self) => {
  if (self !== undefined) {
    return self;
  }
  throw new Error("getOrThrow called on a undefined");
};
export const liftThrowable =
  (f) =>
  (...a) =>
    f(...a);
//= export makeReducer
//= export makeCombinerFailFast
//= export makeReducerFailFast
