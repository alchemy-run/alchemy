// effect/Reducer
export function make(combine, initialValue, combineAll) {
  return {
    combine,
    initialValue,
    combineAll:
      combineAll ??
      ((collection) => {
        let out = initialValue;
        for (const value of collection) {
          out = combine(out, value);
        }
        return out;
      }),
  };
}
export function flip(reducer) {
  return make((self, that) => reducer.combine(that, self), reducer.initialValue);
}
