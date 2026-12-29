import * as Equivalence_ from "./Equivalence.ts";
// effect/Boolean
import { dual } from "./Function.ts";
import * as Order_ from "./Order.ts";
import * as Predicate from "./Predicate.ts";
import * as Reducer from "./Reducer.ts";

export const Boolean = (value) => !!value;
export const isBoolean = Predicate.isBoolean;
//= export match
export const Order = Order_.Boolean;
export const Equivalence = Equivalence_.Boolean;
//= export not
//= export and
//= export nand
//= export or
//= export nor
//= export xor
//= export eqv
//= export implies
//= export every
//= export some
//= export ReducerAnd
//= export ReducerOr
