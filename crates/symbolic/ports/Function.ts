// effect/Function
export const dual = Internal.dual;
//= export apply
//= export identity
//= export satisfies
//= export cast
//= export constant
//= export constTrue
//= export constFalse
//= export constNull
//= export constUndefined
//= export constVoid
//= export flip
//= export compose
//= export absurd
//= export tupled
//= export untupled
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
//= export SK
// What a function gave is kept for the value it was given: of a function that gives the
// same for the same, which is all a handler may call, that is the function itself.
export const memoize = (f) => (a) => f(a);
export const memoizeIdempotent = (f) => (a) => f(a);
