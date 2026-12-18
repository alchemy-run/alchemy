// A client is any binding's: the errors and services of its Effects are
// carried by each binding's own types, not known here.
/** @effect-diagnostics anyUnknownInErrorContext:off */

import * as Effect from "effect/Effect";
import type * as Layer from "effect/Layer";

/**
 * Wrap every invocation surface of a binding client so its returned Effects
 * run with `layer` provided closest. Handles the client shapes bindings
 * return: a callable (the common per-operation client), an object of
 * methods/Effects (multi-method clients), or a bare Effect. Anything else
 * passes through untouched. Proxies preserve identity, extra properties,
 * and method names.
 */
export const wrapClientInvocations = (
  client: unknown,
  layer: Layer.Layer<any, any, never>,
): unknown => {
  const provide = (value: unknown): unknown =>
    // Client Effects come in any shape; each binding's own types carry them.
    Effect.isEffect(value) ? Effect.provide(value as Effect.Effect<any, any, any>, layer) : value;
  if (Effect.isEffect(client)) return provide(client);
  if (typeof client === "function") {
    return new Proxy(client, {
      apply: (target, thisArg, argArray) => provide(Reflect.apply(target, thisArg, argArray)),
    });
  }
  if (typeof client === "object" && client !== null) {
    return new Proxy(client, {
      get: (target, prop, receiver) => {
        const value = Reflect.get(target, prop, receiver);
        if (typeof value === "function") {
          return (...args: any[]) => provide(Reflect.apply(value, target, args));
        }
        return provide(value);
      },
    });
  }
  return client;
};
