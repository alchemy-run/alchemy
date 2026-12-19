// effect/Combiner
export function make(combine) {
  return { combine };
}
export function flip(combiner) {
  return make((self, that) => combiner.combine(that, self));
}
export function min(order) {
  return make((self, that) => (order(self, that) === -1 ? self : that));
}
export function max(order) {
  return make((self, that) => (order(self, that) === 1 ? self : that));
}
export function first() {
  return make((self, _) => self);
}
export function last() {
  return make((_, that) => that);
}
export function constant(a) {
  return make(() => a);
}
export function intercalate(middle) {
  return (combiner) => make((self, that) => combiner.combine(self, combiner.combine(middle, that)));
}
