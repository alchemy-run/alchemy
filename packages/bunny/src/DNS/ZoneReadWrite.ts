import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { Zone } from "./Zone.ts";
import type { ReadZoneClient } from "./ZoneRead.ts";
import type { WriteZoneClient } from "./ZoneWrite.ts";

/**
 * Binding that lets runtime code read a bunny.net DNS zone and change its
 * records.
 *
 * The host's scoped API key gets `DnsZone.Update` and `DnsZone.Statistics`,
 * limited to this zone. Works on any host: a bunny Edge Script, a Cloudflare
 * Worker, a Lambda. Provide {@link ReadWriteZoneHttp} on the host. Bind
 * {@link ZoneRead} instead when the host only reads: its key can't write.
 *
 * ### Reading and writing records at runtime
 * **Example:** Point a name at a new address from a Cloudflare Worker
 * ```typescript
 * import * as Bunny from "@alchemy.run/bunny";
 * import * as Cloudflare from "@alchemy.run/cloudflare";
 * import * as Effect from "effect/Effect";
 * import * as HttpServerResponse from "effect/http/HttpServerResponse";
 *
 * export const Zone = Bunny.DNS.Zone("Zone", { domain: "example.com" });
 *
 * export default class Api extends Cloudflare.Worker<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const zone = yield* Zone;
 *     const dns = yield* Bunny.DNS.ReadWriteZone(zone);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const records = yield* dns.listRecords({ type: "A", search: "home" });
 *         const home = records.find((record) => record.name === "home");
 *         if (home === undefined) {
 *           yield* dns.addRecord({ type: "A", name: "home", value: "203.0.113.10" });
 *         } else if (home.value !== "203.0.113.10") {
 *           yield* dns.updateRecord(home.recordId, { type: "A", value: "203.0.113.10" });
 *         }
 *         return HttpServerResponse.text("updated");
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Bunny.DNS.ReadWriteZoneHttp)),
 * ) {}
 * ```
 *
 * @binding
 * @product Bunny DNS
 */
export interface ZoneReadWrite extends Binding.Service<
  ZoneReadWrite,
  "Bunny.DNS.ZoneReadWrite",
  (zone: Zone) => Effect.Effect<ReadWriteZoneClient>
> {}

export const ZoneReadWrite = Binding.Service<ZoneReadWrite>("Bunny.DNS.ZoneReadWrite");

/** Bind read and write access to a DNS zone: `yield* Bunny.DNS.ReadWriteZone(zone)`. */
export const ReadWriteZone = ZoneReadWrite;

/** Read and write operations on the bound DNS zone. */
export interface ReadWriteZoneClient extends ReadZoneClient, WriteZoneClient {}
