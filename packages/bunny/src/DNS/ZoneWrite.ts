import type {
  AddDnsRecordError,
  DeleteDnsRecordError,
  ImportDnsRecordsError,
  UpdateDnsRecordError,
} from "@distilled.cloud/bunny/core";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { DnsRecordUnexpectedResponse, RecordProps } from "./Record.ts";
import type { Zone } from "./Zone.ts";
import type { ZoneRecord } from "./ZoneRead.ts";

/**
 * Binding that lets runtime code add, change and delete the records of a
 * bunny.net DNS zone, and import a BIND zone file into it.
 *
 * The host's scoped API key gets `DnsZone.Update`, limited to this zone: it
 * is refused on every other zone. bunny.net has no write-only permission:
 * that key can also read the zone, even though this client doesn't. Works on
 * any host: a bunny Edge Script, a Cloudflare Worker, a Lambda. Provide
 * {@link WriteZoneHttp} on the host.
 *
 * Records written at runtime are not in the stack's state. They are deleted
 * with the zone, not with a deploy that no longer mentions them: declare a
 * `Bunny.DNS.Record` for a record the stack should own.
 *
 * ### Writing records at runtime
 * **Example:** Add, change and delete a record from a Cloudflare Worker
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
 *     const dns = yield* Bunny.DNS.WriteZone(zone);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const record = yield* dns.addRecord({
 *           type: "A",
 *           name: "preview",
 *           value: "203.0.113.10",
 *           ttl: 60,
 *         });
 *         // Every setting is sent: one left out returns to its default.
 *         yield* dns.updateRecord(record.recordId, {
 *           type: "A",
 *           value: "203.0.113.20",
 *           ttl: 60,
 *         });
 *         yield* dns.deleteRecord(record.recordId);
 *         return HttpServerResponse.text("done");
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Bunny.DNS.WriteZoneHttp)),
 * ) {}
 * ```
 *
 * **Example:** Publish an ACME challenge and tolerate a second delete
 * ```typescript
 * const challenge = yield* dns.addRecord({
 *   type: "TXT",
 *   name: "_acme-challenge",
 *   value: token,
 *   ttl: 60,
 * });
 * yield* dns.deleteRecord(challenge.recordId).pipe(
 *   Effect.catchTag("DnsRecordNotFound", () => Effect.void),
 * );
 * ```
 *
 * ### Importing a zone file
 * **Example:** Import records in BIND format
 * ```typescript
 * const imported = yield* dns.importRecords(
 *   ["www 300 IN A 203.0.113.10", 'info 300 IN TXT "hello"'].join("\n"),
 * );
 * yield* Effect.log(`${imported.successful} added, ${imported.failed} failed`);
 * ```
 *
 * @binding
 * @product Bunny DNS
 */
export interface ZoneWrite extends Binding.Service<
  ZoneWrite,
  "Bunny.DNS.ZoneWrite",
  (zone: Zone) => Effect.Effect<WriteZoneClient>
> {}

export const ZoneWrite = Binding.Service<ZoneWrite>("Bunny.DNS.ZoneWrite");

/** Bind write access to a DNS zone: `yield* Bunny.DNS.WriteZone(zone)`. */
export const WriteZone = ZoneWrite;

/** A record to add: the props of a `Bunny.DNS.Record`, without the zone. */
export type ZoneRecordInput = Omit<RecordProps, "zoneId">;

/**
 * The settings a record is changed to: the props of a `Bunny.DNS.Record`
 * without the zone and the name. bunny.net ignores a new `type`: pass the
 * record's own.
 */
export type ZoneRecordUpdate = Omit<RecordProps, "zoneId" | "name">;

/** What {@link WriteZoneClient.importRecords} did with the file's records. */
export interface ZoneImportResult {
  /** Records added to the zone. */
  successful: number;
  /** Records bunny.net could not add. */
  failed: number;
  /** Records left out, e.g. the file's own `SOA` and `NS` records. */
  skipped: number;
}

/** Write operations on the bound DNS zone. */
export interface WriteZoneClient {
  /**
   * Add a record. A zone may hold several records of the same type, name and
   * value: adding twice makes two. The `A` records of a name share one TTL,
   * as do its `AAAA` records: one added next to others takes theirs.
   */
  addRecord(
    record: ZoneRecordInput,
  ): Effect.Effect<ZoneRecord, AddDnsRecordError | DnsRecordUnexpectedResponse, RuntimeContext>;
  /**
   * Set a record's settings, as an update of a `Bunny.DNS.Record` does: a
   * setting left out returns to its default. The record's name and type
   * can't change. A new `ttl` on an `A` or `AAAA` record applies to every
   * record of that name and type. Fails with `DnsRecordNotFound` when the
   * zone has no record with this id.
   */
  updateRecord(
    recordId: number,
    record: ZoneRecordUpdate,
  ): Effect.Effect<void, UpdateDnsRecordError, RuntimeContext>;
  /** Delete a record. Fails with `DnsRecordNotFound` when the zone has no record with this id. */
  deleteRecord(recordId: number): Effect.Effect<void, DeleteDnsRecordError, RuntimeContext>;
  /**
   * Add the records of a BIND zone file to the zone. Records already there
   * are kept, so importing a file twice doubles its records.
   */
  importRecords(
    zoneFile: string,
  ): Effect.Effect<ZoneImportResult, ImportDnsRecordsError, RuntimeContext>;
}
