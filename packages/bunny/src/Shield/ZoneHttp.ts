import type * as Effect from "effect/Effect";
import type { ApiKeyPermission } from "../Account/ApiKey.ts";
import type * as BunnyBindings from "../BunnyBindings.ts";
import { makeScopedKeyBinding } from "../internal/ScopedKeyBinding.ts";
import type { Zone } from "./Zone.ts";

/**
 * Shared scaffolding for the HTTP-backed bindings on a Shield zone (metrics,
 * event logs, triggered rules).
 *
 * The Shield API takes the same scoped key as the rest of the account API.
 * A key's `shield` resources are Shield zone ids, not pull zone ids: a key
 * created with a pull zone id is refused (`scopedapikey.validation`,
 * verified live 2026-12-19).
 *
 * NOT exported from `index.ts`.
 */
export const makeHttpShieldZoneBinding = <Operations, Client>(options: {
  /** The distilled operations, each resolved with `BunnyBindings.withCredentials`. */
  operations: Effect.Effect<Operations>;
  /** The one permission the operations need on the bound zone. */
  permission: ApiKeyPermission;
  /** Label the binding: ``(bind, zone) => bind`Bunny.Shield.ReadMetrics(${zone})` ``. */
  bind: (
    bind: BunnyBindings.BindHost,
    zone: Zone,
  ) => (data: BunnyBindings.HostBinding) => Effect.Effect<void>;
  makeClient: (operations: Operations, shieldZoneId: Effect.Effect<number>) => Client;
}) =>
  makeScopedKeyBinding<Zone, Operations, Client>({
    operations: options.operations,
    id: (zone) => zone.shieldZoneId,
    grant: (zone) => ({
      permissions: [options.permission],
      resources: { shield: [zone.shieldZoneId] },
    }),
    bind: options.bind,
    makeClient: options.makeClient,
  });
