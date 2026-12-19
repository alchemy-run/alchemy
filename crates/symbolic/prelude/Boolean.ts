import * as Equivalence_ from "./Equivalence.ts";
// effect/Boolean
import { dual } from "./Function.ts";
import * as Order_ from "./Order.ts";
import * as Predicate from "./Predicate.ts";
import * as Reducer from "./Reducer.ts";

export const Boolean = (value) => !!value;
export const isBoolean = Predicate.isBoolean;
export const match = dual(2, (value, options) => (value ? options.onTrue() : options.onFalse()));
export const Order = Order_.Boolean;
export const Equivalence = Equivalence_.Boolean;
export const not = (self) => !self;
export const and = dual(2, (self, that) => self && that);
export const nand = dual(2, (self, that) => !(self && that));
export const or = dual(2, (self, that) => self || that);
export const nor = dual(2, (self, that) => !(self || that));
export const xor = dual(2, (self, that) => (!self && that) || (self && !that));
export const eqv = dual(2, (self, that) => !xor(self, that));
export const implies = dual(2, (self, that) => (self ? that : true));
export const every = (collection) => {
  for (const b of collection) {
    if (!b) {
      return false;
    }
  }
  return true;
};
export const some = (collection) => {
  for (const b of collection) {
    if (b) {
      return true;
    }
  }
  return false;
};
export const ReducerAnd = Reducer.make((a, b) => a && b, true);
export const ReducerOr = Reducer.make((a, b) => a || b, false);
