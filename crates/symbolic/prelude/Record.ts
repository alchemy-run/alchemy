import * as Equal from "./Equal.ts";
// effect/Record
import { dual, identity } from "./Function.ts";
import * as Option from "./Option.ts";
import * as Reducer from "./Reducer.ts";
import * as R from "./Result.ts";

export const empty = () => ({});
export const isEmptyRecord = (self) => Object.keys(self).length === 0;
export const isEmptyReadonlyRecord = isEmptyRecord;
export const fromIterableWith = dual(2, (self, f) => {
  let out = {};
  for (const a of self) {
    const [k, b] = f(a);
    out[k] = b;
  }
  return out;
});
export const fromIterableBy = dual(2, (items, f) => fromIterableWith(items, (a) => [f(a), a]));
export const fromEntries = (entries) => Internal.fromEntries([...entries]);
export const collect = dual(2, (self, f) => {
  const out = [];
  for (const key of keys(self)) {
    out.push(f(key, self[key]));
  }
  return out;
});
export const toEntries = collect((key, value) => [key, value]);
export const size = (self) => keys(self).length;
export const has = dual(2, (self, key) => Internal.has(self, key));
export const get = dual(2, (self, key) =>
  Internal.has(self, key) ? Option.some(self[key]) : Option.none(),
);
export const modify = dual(3, (self, key, f) => {
  if (!has(self, key)) return Option.none();
  return Option.some({ ...self, [key]: f(self[key]) });
});
export const replace = dual(3, (self, key, b) => modify(self, key, () => b));
export const remove = dual(2, (self, key) => {
  if (!has(self, key)) {
    return { ...self };
  }
  return Internal.omit({ ...self }, key);
});
export const pop = dual(2, (self, key) =>
  has(self, key) ? Option.some([self[key], remove(self, key)]) : Option.none(),
);
export const map = dual(2, (self, f) => {
  let out = { ...self };
  for (const key of keys(self)) {
    out[key] = f(self[key], key);
  }
  return out;
});
export const mapKeys = dual(2, (self, f) => {
  let out = {};
  for (const key of keys(self)) {
    const a = self[key];
    out[f(key, a)] = a;
  }
  return out;
});
export const mapEntries = dual(2, (self, f) => {
  let out = {};
  for (const key of keys(self)) {
    const [k, b] = f(self[key], key);
    out[k] = b;
  }
  return out;
});
export const filterMap = dual(2, (self, f) => {
  let out = {};
  for (const key of keys(self)) {
    const result = f(self[key], key);
    if (R.isSuccess(result)) {
      out[key] = result.success;
    }
  }
  return out;
});
export const filter = dual(2, (self, predicate) => {
  let out = {};
  for (const key of keys(self)) {
    if (predicate(self[key], key)) {
      out[key] = self[key];
    }
  }
  return out;
});
export const getSomes = (self) => {
  let out = {};
  for (const key of keys(self)) {
    const option = self[key];
    if (Option.isSome(option)) {
      out[key] = option.value;
    }
  }
  return out;
};
export const getFailures = (self) => {
  let out = {};
  for (const key of keys(self)) {
    const value = self[key];
    if (R.isFailure(value)) {
      out[key] = value.failure;
    }
  }
  return out;
};
export const getSuccesses = (self) => {
  let out = {};
  for (const key of keys(self)) {
    const value = self[key];
    if (R.isSuccess(value)) {
      out[key] = value.success;
    }
  }
  return out;
};
export const partition = dual(2, (self, f) => {
  let passes = {};
  let fails = {};
  for (const key of keys(self)) {
    const e = f(self[key], key);
    if (R.isFailure(e)) {
      fails[key] = e.failure;
    } else {
      passes[key] = e.success;
    }
  }
  return [passes, fails];
});
export const separate = partition(identity);
export const keys = (self) => Object.keys(self);
export const values = (self) => collect(self, (_, a) => a);
export const set = dual(3, (self, key, value) => ({ ...self, [key]: value }));
export const isSubrecordBy = (equivalence) =>
  dual(2, (self, that) => {
    for (const key of keys(self)) {
      if (!has(that, key) || !equivalence(self[key], that[key])) {
        return false;
      }
    }
    return true;
  });
export const isSubrecord = isSubrecordBy(Equal.asEquivalence());
export const reduce = dual(3, (self, zero, f) => {
  let out = zero;
  for (const key of keys(self)) {
    out = f(out, self[key], key);
  }
  return out;
});
export const every = dual(2, (self, refinement) => {
  for (const key of keys(self)) {
    if (!refinement(self[key], key)) {
      return false;
    }
  }
  return true;
});
export const some = dual(2, (self, predicate) => {
  for (const key of keys(self)) {
    if (predicate(self[key], key)) {
      return true;
    }
  }
  return false;
});
export const union = dual(3, (self, that, combine) => {
  if (isEmptyRecord(self)) {
    return { ...that };
  }
  if (isEmptyRecord(that)) {
    return { ...self };
  }
  let out = {};
  for (const key of keys(self)) {
    if (has(that, key)) {
      out[key] = combine(self[key], that[key]);
    } else {
      out[key] = self[key];
    }
  }
  for (const key of keys(that)) {
    if (!has(out, key)) {
      out[key] = that[key];
    }
  }
  return out;
});
export const intersection = dual(3, (self, that, combine) => {
  let out = {};
  if (isEmptyRecord(self) || isEmptyRecord(that)) {
    return out;
  }
  for (const key of keys(self)) {
    if (has(that, key)) {
      out[key] = combine(self[key], that[key]);
    }
  }
  return out;
});
export const difference = dual(2, (self, that) => {
  if (isEmptyRecord(self)) {
    return { ...that };
  }
  if (isEmptyRecord(that)) {
    return { ...self };
  }
  let out = {};
  for (const key of keys(self)) {
    if (!has(that, key)) {
      out[key] = self[key];
    }
  }
  for (const key of keys(that)) {
    if (!has(self, key)) {
      out[key] = that[key];
    }
  }
  return out;
});
export const makeEquivalence = (equivalence) => {
  const is = isSubrecordBy(equivalence);
  return (self, that) => is(self, that) && is(that, self);
};
export const singleton = (key, value) => ({ [key]: value });
export function makeReducerUnion(combiner) {
  return Reducer.make((self, that) => union(self, that, combiner.combine), {});
}
export function makeReducerIntersection(combiner) {
  return Reducer.make((self, that) => intersection(self, that, combiner.combine), {});
}
export const findFirst = dual(2, (self, f) => {
  const k = keys(self);
  for (let i = 0; i < k.length; i++) {
    const key = k[i];
    if (f(self[key], key)) {
      return Option.some([key, self[key]]);
    }
  }
  return Option.none();
});
