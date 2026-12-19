// effect/Predicate
import { dual } from "./Function.ts";

// What a value is, where the engine holds none of that kind: a date, a map, a promise. A
// value a handler holds is none of them, and what the library itself made is not asked.
const never = (_) => false;

export const mapInput = dual(2, (self, f) => (b) => self(f(b)));
export const isTupleOf = dual(2, (self, n) => self.length === n);
export const isTupleOfAtLeast = dual(2, (self, n) => self.length >= n);
export function isTruthy(input) {
  return !!input;
}
export const isSet = never;
export const isMap = never;
export function isString(input) {
  return typeof input === "string";
}
export function isNumber(input) {
  return typeof input === "number";
}
export function isBoolean(input) {
  return typeof input === "boolean";
}
export function isBigInt(input) {
  return typeof input === "bigint";
}
export function isSymbol(input) {
  return typeof input === "symbol";
}
export function isPropertyKey(u) {
  return isString(u) || isNumber(u) || isSymbol(u);
}
export function isFunction(input) {
  return typeof input === "function";
}
export function isUndefined(input) {
  return input === undefined;
}
export function isNotUndefined(input) {
  return input !== undefined;
}
export function isNull(input) {
  return input === null;
}
export function isNotNull(input) {
  return input !== null;
}
export function isNullish(input) {
  return input === null || input === undefined;
}
export function isNotNullish(input) {
  return input != null;
}
export function isNever(_) {
  return false;
}
export function isUnknown(_) {
  return true;
}
export function isObjectOrArray(input) {
  return typeof input === "object" && input !== null;
}
export function isObject(input) {
  return typeof input === "object" && input !== null && !Array.isArray(input);
}
export function isReadonlyObject(input) {
  return isObject(input);
}
export function isObjectKeyword(input) {
  return (typeof input === "object" && input !== null) || isFunction(input);
}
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
export const compose = dual(2, (ab, bc) => (a) => ab(a) && bc(a));
export function Tuple(elements) {
  return (as) => {
    for (let i = 0; i < elements.length; i++) {
      if (elements[i](as[i]) === false) {
        return false;
      }
    }
    return true;
  };
}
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
export function not(self) {
  return (a) => !self(a);
}
export const or = dual(2, (self, that) => (a) => self(a) || that(a));
export const and = dual(2, (self, that) => (a) => self(a) && that(a));
export const xor = dual(2, (self, that) => (a) => self(a) !== that(a));
export const eqv = dual(2, (self, that) => (a) => self(a) === that(a));
export const implies = dual(
  2,
  (antecedent, consequent) => (a) => (antecedent(a) ? consequent(a) : true),
);
export const nor = dual(2, (self, that) => (a) => !(self(a) || that(a)));
export const nand = dual(2, (self, that) => (a) => !(self(a) && that(a)));
export function every(collection) {
  return (a) => {
    for (const p of collection) {
      if (!p(a)) {
        return false;
      }
    }
    return true;
  };
}
export function some(collection) {
  return (a) => {
    for (const p of collection) {
      if (p(a)) {
        return true;
      }
    }
    return false;
  };
}
