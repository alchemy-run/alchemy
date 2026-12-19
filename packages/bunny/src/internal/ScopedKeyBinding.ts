import type * as Output from "alchemy/Output";
import * as Effect from "effect/Effect";
import * as BunnyBindings from "../BunnyBindings.ts";

/**
 * Shared scaffolding for the HTTP-backed bindings that read one resource
 * through the account API (Shield metrics, load balancer, video library and
 * storage zone statistics).
 *
 * Each binding adds its permissions, limited to the bound resource, to the
 * host's scoped API key through {@link BunnyBindings.Bind}, and calls its
 * distilled operations with that key. bunny.net checks the resource on every
 * one of them: the same call on a second resource of the type answers 403
 * `scopedApiKey.forbidden` (verified live 2026-12-19 for `shield`,
 * `loadbalancer`, `videolibrary` and `storagezone`).
 */
export const makeScopedKeyBinding = <Resource, Operations, Client>(options: {
  /** The distilled operations, each resolved with {@link BunnyBindings.withCredentials}. */
  operations: Effect.Effect<Operations>;
  /** Id of the bound resource, which every call is addressed to. */
  id: (resource: Resource) => Output.Output<number, never>;
  /** The permissions the operations need, limited to the bound resource. */
  grant: (resource: Resource) => BunnyBindings.HostBinding;
  /** Label the binding: ``(bind, zone) => bind`Bunny.Shield.ReadMetrics(${zone})` ``. */
  bind: (
    bind: BunnyBindings.BindHost,
    resource: Resource,
  ) => (data: BunnyBindings.HostBinding) => Effect.Effect<void>;
  makeClient: (operations: Operations, id: Effect.Effect<number>) => Client;
}) =>
  Effect.gen(function* () {
    const bind = yield* BunnyBindings.Bind;
    const operations = yield* options.operations;

    return Effect.fn(function* (resource: Resource) {
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        yield* options.bind(bind, resource)(options.grant(resource));
      }
      const id = yield* options.id(resource);
      return options.makeClient(operations, id);
    });
  });
