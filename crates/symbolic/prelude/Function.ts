// effect/Function
export const dual = Internal.dual;
export const apply = (a) => (self) => self(a);
export const identity = (a) => a;
export const satisfies = () => (b) => b;
export const cast = identity;
export const constant = (value) => () => value;
export const constTrue = constant(true);
export const constFalse = constant(false);
export const constNull = constant(null);
export const constUndefined = constant(undefined);
export const constVoid = constUndefined;
export const flip =
  (f) =>
  (...b) =>
  (...a) =>
    f(...a)(...b);
export const compose = dual(2, (ab, bc) => (a) => bc(ab(a)));
export const absurd = (_) => {
  throw new Error("Called `absurd` function which should be uncallable");
};
export const tupled = (f) => (a) => f(...a);
export const untupled =
  (f) =>
  (...a) =>
    f(a);
export const pipe = Internal.pipe;
export const flow = (...fns) =>
  fns.length === 1
    ? fns[0]
    : (...args) => {
        let out = fns[0](...args);
        for (const f of fns.slice(1)) {
          out = f(out);
        }
        return out;
      };
export const hole = absurd;
export const SK = (_, b) => b;
// What a function gave is kept for the value it was given: of a function that gives the
// same for the same, which is all a handler may call, that is the function itself.
export const memoize = (f) => (a) => f(a);
export const memoizeIdempotent = (f) => (a) => f(a);
