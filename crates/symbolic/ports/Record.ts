import * as Equal from "./Equal.ts";
// effect/Record
import { dual, identity } from "./Function.ts";
import * as Option from "./Option.ts";
import * as Reducer from "./Reducer.ts";
import * as R from "./Result.ts";

//= export empty
//= export isEmptyRecord
//= export isEmptyReadonlyRecord
export const fromIterableWith = dual(2, (self, f) => {
  let out = {};
  for (const a of self) {
    const [k, b] = f(a);
    out[k] = b;
  }
  return out;
});
//= export fromIterableBy
export const fromEntries = (entries) => Internal.fromEntries([...entries]);
//= export collect
//= export toEntries
//= export size
export const has = dual(2, (self, key) => Internal.has(self, key));
export const get = dual(2, (self, key) =>
  Internal.has(self, key) ? Option.some(self[key]) : Option.none(),
);
export const modify = dual(3, (self, key, f) => {
  if (!has(self, key)) return Option.none();
  return Option.some({ ...self, [key]: f(self[key]) });
});
//= export replace
export const remove = dual(2, (self, key) => {
  if (!has(self, key)) {
    return { ...self };
  }
  return Internal.omit({ ...self }, key);
});
//= export pop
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
    const value = self[key];
    if (predicate(value, key)) {
      out[key] = value;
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
//= export separate
//= export keys
//= export values
export const set = dual(3, (self, key, value) => ({ ...self, [key]: value }));
//= export isSubrecordBy
//= export isSubrecord
//= export reduce
//= export every
//= export some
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
//= export makeEquivalence
export const singleton = (key, value) => ({ [key]: value });
//= export makeReducerUnion
//= export makeReducerIntersection
//= export findFirst
