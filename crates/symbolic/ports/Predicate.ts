// effect/Predicate
import { dual } from "./Function.ts";

// What a value is, where the engine holds none of that kind: a date, a map, a promise. A
// value a handler holds is none of them, and what the library itself made is not asked.
const never = (_) => false;

//= export mapInput
//= export isTupleOf
//= export isTupleOfAtLeast
//= export isTruthy
export const isSet = never;
export const isMap = never;
//= export isString
//= export isNumber
//= export isBoolean
//= export isBigInt
//= export isSymbol
//= export isPropertyKey
//= export isFunction
//= export isUndefined
//= export isNotUndefined
//= export isNull
//= export isNotNull
//= export isNullish
//= export isNotNullish
//= export isNever
//= export isUnknown
//= export isObjectOrArray
//= export isObject
//= export isReadonlyObject
//= export isObjectKeyword
export const hasProperty = dual(
  2,
  (self, property) => isObjectKeyword(self) && Internal.in(self, property),
);
export const isError = (input) => Internal.isError(input);
export const isUint8Array = never;
export const isDate = never;
export function isIterable(input) {
  return Internal.iterable(input);
}
export const isPromise = never;
export const isPromiseLike = never;
export const isRegExp = never;
//= export compose
//= export Tuple
export function Struct(fields) {
  const keys = Object.keys(fields);
  return (a) => {
    for (const key of keys) {
      if (!fields[key](a[key])) {
        return false;
      }
    }
    return true;
  };
}
//= export not
//= export or
//= export and
//= export xor
//= export eqv
//= export implies
//= export nor
//= export nand
//= export every
//= export some
