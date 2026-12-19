import * as Bunny from "@alchemy.run/bunny";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as core from "@distilled.cloud/bunny/core";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { respond } from "./respond.ts";
import { BoundZone } from "./zones.ts";

/**
 * A Cloudflare Worker that only reads a bunny.net DNS zone: its scoped key
 * holds `DnsZone.Read` and `DnsZone.Statistics` on that one zone. One route
 * per operation.
 */
export default class DnsReaderWorker extends Cloudflare.Worker<DnsReaderWorker>()(
  "BunnyDnsReaderWorker",
  { main: import.meta.url, compatibility: { flags: ["nodejs_compat"] } },
  Effect.gen(function* () {
    const zone = yield* BoundZone;
    const dns = yield* Bunny.DNS.ReadZone(zone);

    // The same operations without the binding's client, with the host's key:
    // to prove the key itself is refused, not just the client.
    const addRecord = yield* Bunny.BunnyBindings.withCredentials(core.addDnsRecord);
    const getZone = yield* Bunny.BunnyBindings.withCredentials(core.getDnsZone);
    const zoneId = yield* zone.zoneId;

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.url, "http://worker");
        const param = (name: string) => url.searchParams.get(name) ?? undefined;
        switch (url.pathname) {
          case "/zone":
            return yield* respond(dns.getZone());
          case "/records":
            return yield* respond(
              dns.listRecords({
                type: param("type") as Bunny.DNS.RecordType | undefined,
                search: param("search"),
              }),
            );
          case "/export":
            return yield* respond(dns.exportZone());
          case "/statistics":
            return yield* respond(dns.getStatistics());
          case "/add-with-bound-key":
            return yield* respond(
              Effect.gen(function* () {
                const id = yield* zoneId;
                return yield* addRecord({
                  zoneId: id,
                  Type: 0,
                  Name: "forbidden",
                  Value: "192.0.2.1",
                });
              }),
            );
          case "/other-zone":
            return yield* respond(
              Effect.map(getZone({ id: Number(param("id")), view: 1 }), (found) => found.Domain),
            );
          default:
            return HttpServerResponse.text("ok");
        }
      }),
    };
  }).pipe(Effect.provide(Bunny.DNS.ReadZoneHttp)),
) {}
