// effect/internal/doNotation
import { dual } from "./Function.ts";

export const let_ = (map) => dual(3, (self, name, f) => map(self, (a) => ({ ...a, [name]: f(a) })));
export const bindTo = (map) => dual(2, (self, name) => map(self, (a) => ({ [name]: a })));
export const bind = (map, flatMap) =>
  dual(3, (self, name, f) => flatMap(self, (a) => map(f(a), (b) => ({ ...a, [name]: b }))));
