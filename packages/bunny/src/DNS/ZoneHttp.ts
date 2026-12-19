import * as core from "@distilled.cloud/bunny/core";
import * as Effect from "effect/Effect";
import type { ApiKeyPermission } from "../Account/ApiKey.ts";
import * as BunnyBindings from "../BunnyBindings.ts";
import type { Zone } from "./Zone.ts";

/**
 * Shared scaffolding for the HTTP-backed DNS zone bindings.
 *
 * DNS is part of the account API, so a host calls it with its scoped API
 * key. A binding adds the permissions its access level needs, limited to the
 * bound zone, to that key through {@link BunnyBindings.Bind}: the host can't
 * touch any other zone, and a read binding's key can't change records.
 *
 * NOT exported from `index.ts`.
 */

/** The distilled DNS operations, resolved once per binding layer. */
const zoneOperations = Effect.all({
  getZone: BunnyBindings.withCredentials(core.getDnsZone),
  listRecords: BunnyBindings.withCredentials(core.listDnsRecords),
  exportZone: BunnyBindings.withCredentials(core.exportDnsZone),
  getStatistics: BunnyBindings.withCredentials(core.getDnsZoneStatistics),
  addRecord: BunnyBindings.withCredentials(core.addDnsRecord),
  updateRecord: BunnyBindings.withCredentials(core.updateDnsRecord),
  deleteRecord: BunnyBindings.withCredentials(core.deleteDnsRecord),
  importRecords: BunnyBindings.withCredentials(core.importDnsRecords),
});

export type ZoneOperations = Effect.Success<typeof zoneOperations>;

export const makeHttpZoneBinding = <Client>(options: {
  /** What the host's key may do to the zone. */
  permissions: ApiKeyPermission[];
  /** Label the binding: ``(bind, zone) => bind`Bunny.DNS.ReadZone(${zone})` ``. */
  bind: (
    bind: BunnyBindings.BindHost,
    zone: Zone,
  ) => (data: BunnyBindings.HostBinding) => Effect.Effect<void>;
  makeClient: (operations: ZoneOperations, zoneId: Effect.Effect<number>) => Client;
}) =>
  Effect.gen(function* () {
    const bind = yield* BunnyBindings.Bind;
    const operations = yield* zoneOperations;

    return Effect.fn(function* (zone: Zone) {
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        yield* options.bind(
          bind,
          zone,
        )({ permissions: options.permissions, resources: { dnszone: [zone.zoneId] } });
      }
      const zoneId = yield* zone.zoneId;
      return options.makeClient(operations, zoneId);
    });
  });
