// effect/Context
//
// The services a program runs with, each under a key. A key is what `Context.Service`
// makes: a class of the model that extends one is that key, under the class's name. The
// library keeps a context as a map with layers over it: here it is the services it holds,
// each under the text its key is named by, which is all that code reads of it.
import { dual } from "./Function.ts";
import * as Option from "./Option.ts";

// A key: a function, as a class is, that holds the text it is named by. One with a value
// of its own where nothing provides it is a reference.
const keyOf = (key, options) =>
  Internal.callable(() => undefined, {
    key,
    of: (service) => service,
    context: (service) => wrap([[key, service]]),
    $service: key,
    ...(options?.defaultValue ? { defaultValue: options.defaultValue, $reference: true } : {}),
    ...(options?.make ? { make: options.make } : {}),
  });
export const Service = (...args) => (args.length > 0 ? keyOf(args[0], args[1]) : keyOf);
//= export Reference
// The services, each a pair of the text its key is named by and what is provided under it.
const wrap = (services) =>
  Internal.make("Context", { $services: services, $equal: Internal.ordered(services) });
const servicesOf = (self) => {
  if (!isContext(self)) {
    throw new TypeError("Cannot read properties of undefined");
  }
  return self.$services;
};
const indexOf = (services, key) => {
  for (let i = 0; i < services.length; i++) {
    if (services[i][0] === key) return i;
  }
  return -1;
};
const put = (services, key, service) => {
  const at = indexOf(services, key);
  return at === -1
    ? [...services, [key, service]]
    : services.map((pair, i) => (i === at ? [key, service] : pair));
};
export const isContext = (u) => Internal.is(u, "Context");
export const isKey = (u) => Internal.serviceKey(u) !== undefined;
export const isReference = (u) =>
  Internal.serviceKey(u) !== undefined && u.defaultValue !== undefined;
const emptyContext = wrap([]);
//= export empty
export const make = (key, service) => wrap([[key.key, service]]);
//= export add
export const addUnsafe = (self, key, service) => wrap(put(servicesOf(self), key, service));
//= export addOrOmit
// The value a reference has where nothing provides it: what it gives the first time it
// is asked, which the library keeps for every time after.
const getDefaultValue = (ref) => ref.defaultValue();
export const getOrElse = dual(3, (self, key, orElse) => {
  const services = servicesOf(self);
  const at = indexOf(services, key.key);
  if (at !== -1) return services[at][1];
  return isReference(key) ? getDefaultValue(key) : orElse();
});
export const getOrUndefined = dual(2, (self, key) => {
  const services = servicesOf(self);
  const at = indexOf(services, key.key);
  return at === -1 ? undefined : services[at][1];
});
export const getUnsafe = dual(2, (self, service) => {
  const services = servicesOf(self);
  const at = indexOf(services, service.key);
  if (at === -1) {
    if (isReference(service)) return getDefaultValue(service);
    throw new Error(`Service not found${service.key ? `: ${service.key}` : ""}`);
  }
  return services[at][1];
});
//= export get
export const getOption = dual(2, (self, service) => {
  const services = servicesOf(self);
  const at = indexOf(services, service.key);
  if (at !== -1) return Option.some(services[at][1]);
  return isReference(service) ? Option.some(getDefaultValue(service)) : Option.none();
});
export const merge = dual(2, (self, that) => {
  const left = servicesOf(self);
  if (left.length === 0) return that;
  const right = servicesOf(that);
  if (right.length === 0) return self;
  let out = left;
  for (const [key, service] of right) {
    out = put(out, key, service);
  }
  return wrap(out);
});
export const mergeAll = (...ctxs) => {
  let out = [];
  for (const ctx of ctxs) {
    for (const [key, service] of servicesOf(ctx)) {
      out = put(out, key, service);
    }
  }
  return wrap(out);
};
export const pick =
  (...services) =>
  (self) => {
    const keep = services.map((key) => key.key);
    return wrap(servicesOf(self).filter(([key]) => keep.includes(key)));
  };
export const omit =
  (...keys) =>
  (self) => {
    const gone = keys.map((key) => key.key);
    return wrap(servicesOf(self).filter(([key]) => !gone.includes(key)));
  };
