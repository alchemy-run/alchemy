import * as Bunny from "@alchemy.run/bunny";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as core from "@distilled.cloud/bunny/core";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import { respond } from "./respond.ts";
import { BoundZone } from "./zones.ts";

/**
 * A Cloudflare Worker that writes a bunny.net DNS zone: its scoped key holds
 * `DnsZone.Update` and `DnsZone.Statistics` on that one zone. One route per
 * operation.
 */
export default class DnsWriterWorker extends Cloudflare.Worker<DnsWriterWorker>()(
  "BunnyDnsWriterWorker",
  { main: import.meta.url, compatibility: { flags: ["nodejs_compat"] } },
  Effect.gen(function* () {
    const zone = yield* BoundZone;
    const writer = yield* Bunny.DNS.WriteZone(zone);
    const dns = yield* Bunny.DNS.ReadWriteZone(zone);

    // A write to another zone with the host's key, without the client.
    const addRecord = yield* Bunny.BunnyBindings.withCredentials(core.addDnsRecord);

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.url, "http://worker");
        const param = (name: string) => url.searchParams.get(name) ?? undefined;
        const type = (param("type") ?? "A") as Bunny.DNS.RecordType;
        const name = param("name") ?? "";
        const value = param("value") ?? "";
        const ttl = Number(param("ttl") ?? 300);
        const recordId = Number(param("id"));
        switch (url.pathname) {
          case "/write/add":
            return yield* respond(writer.addRecord({ type, name, value, ttl }));
          case "/write/update":
            return yield* respond(
              writer.updateRecord(recordId, { type, value, ttl, comment: param("comment") }),
            );
          case "/write/delete":
            return yield* respond(writer.deleteRecord(recordId));
          case "/write/import":
            return yield* respond(writer.importRecords(param("file") ?? ""));
          case "/readwrite/roundtrip":
            return yield* respond(
              Effect.gen(function* () {
                const added = yield* dns.addRecord({ type: "TXT", name, value: "first", ttl: 60 });
                const listed = yield* dns.listRecords({ type: "TXT", search: name });
                yield* dns.updateRecord(added.recordId, { type: "TXT", value: "second", ttl: 120 });
                const updated = yield* dns.listRecords({ type: "TXT", search: name });
                yield* dns.deleteRecord(added.recordId);
                const after = yield* dns.listRecords({ type: "TXT", search: name });
                const zoneFile = yield* dns.exportZone();
                const statistics = yield* dns.getStatistics();
                const settings = yield* dns.getZone();
                return { added, listed, updated, after, zoneFile, statistics, settings };
              }),
            );
          case "/other-zone/add":
            return yield* respond(
              addRecord({ zoneId: recordId, Type: 0, Name: "forbidden", Value: "192.0.2.1" }),
            );
          default:
            return HttpServerResponse.text("ok");
        }
      }),
    };
  }).pipe(Effect.provide(Layer.mergeAll(Bunny.DNS.WriteZoneHttp, Bunny.DNS.ReadWriteZoneHttp))),
) {}
