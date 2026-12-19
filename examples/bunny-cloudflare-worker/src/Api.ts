// A Cloudflare Worker that publishes files to bunny.net: it uploads to an
// Edge Storage zone and purges the file's URL from the CDN in front of it.
// The Worker is a foreign host to bunny.net, so each binding's credential is
// bound into the Worker as a secret.
import * as Bunny from "@alchemy.run/bunny";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";

export const Files = Bunny.Storage.StorageZone("Files", {});

/** The CDN that serves the storage zone on `<name>.b-cdn.net`. */
export const Cdn = Effect.gen(function* () {
  const files = yield* Files;
  return yield* Bunny.CDN.PullZone("Cdn", { storageZoneId: files.storageZoneId });
});

export default class Api extends Cloudflare.Worker<Api>()(
  "Api",
  { main: import.meta.url, compatibility: { flags: ["nodejs_compat"] } },
  Effect.gen(function* () {
    // Construction: the zone's password, and an API key that may purge this
    // one pull zone and nothing else.
    const zone = yield* Files;
    const cdn = yield* Cdn;
    const files = yield* Bunny.Storage.WriteZone(zone);
    const purgeUrl = yield* Bunny.CDN.PurgeUrl(cdn);
    const cdnUrl = yield* cdn.url;

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const { pathname } = new URL(request.url, "http://worker");
        if (request.method !== "PUT" || !pathname.startsWith("/files/") || pathname.endsWith("/")) {
          return HttpServerResponse.text("PUT /files/<name>");
        }
        const path = pathname.slice("/files/".length);
        const base = yield* cdnUrl;
        const url = `${base}/${path}`;
        const body = yield* request.text;

        yield* files.uploadFile(path, body);
        yield* purgeUrl({ url });
        return yield* HttpServerResponse.json({ url }, { status: 201 });
      }).pipe(Effect.orDie),
    };
  }).pipe(Effect.provide(Layer.mergeAll(Bunny.Storage.WriteZoneHttp, Bunny.CDN.PurgeUrlHttp))),
) {}
