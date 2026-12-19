import * as Effect from "effect/Effect";
import type { ApiKeyPermission } from "../Account/ApiKey.ts";
import * as BunnyBindings from "../BunnyBindings.ts";
import type { PullZone } from "./PullZone.ts";

/**
 * Shared scaffolding for the HTTP-backed bindings on a pull zone (purge,
 * statistics, logs).
 *
 * Each binding adds one permission, limited to the bound pull zone, to the
 * host's scoped API key through {@link BunnyBindings.Bind}, and calls its
 * distilled operations with that key. bunny.net checks the zone on every one
 * of them, including the account-level `POST /purge`, which it matches to a
 * zone by the URL's hostname (verified live 2026-12-19).
 *
 * NOT exported from `index.ts`.
 */
export const makeHttpPullZoneBinding = <Operations, Client>(options: {
  /** The distilled operations, each resolved with {@link BunnyBindings.withCredentials}. */
  operations: Effect.Effect<Operations>;
  /** The one permission the operations need on the bound zone. */
  permission: ApiKeyPermission;
  /** Label the binding: ``(bind, zone) => bind`Bunny.CDN.PurgeCache(${zone})` ``. */
  bind: (
    bind: BunnyBindings.BindHost,
    zone: PullZone,
  ) => (data: BunnyBindings.HostBinding) => Effect.Effect<void>;
  makeClient: (operations: Operations, pullZoneId: Effect.Effect<number>) => Client;
}) =>
  Effect.gen(function* () {
    const bind = yield* BunnyBindings.Bind;
    const operations = yield* options.operations;

    return Effect.fn(function* (zone: PullZone) {
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        yield* options.bind(
          bind,
          zone,
        )({ permissions: [options.permission], resources: { pullzone: [zone.pullZoneId] } });
      }
      const pullZoneId = yield* zone.pullZoneId;
      return options.makeClient(operations, pullZoneId);
    });
  });
