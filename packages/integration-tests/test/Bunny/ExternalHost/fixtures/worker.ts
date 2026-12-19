import * as Bunny from "@alchemy.run/bunny";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as core from "@distilled.cloud/bunny/core";
import * as storage from "@distilled.cloud/bunny/storage";
import { RuntimeContext } from "alchemy/RuntimeContext";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";

export const Zone = Bunny.Storage.StorageZone("ExternalHostZone", {});

/** The env var `ReadZone` binds the zone's read-only password under. */
const READ_PASSWORD_ENV = "ALCHEMY_BUNNY_STORAGE_ExternalHostZone_READ_PASSWORD";

/**
 * A Cloudflare Worker using bunny.net bindings: an external host, so each
 * binding's credential is bound into the Worker's env as a secret. One route
 * per operation; each answers `{ ok, result }` or `{ ok, tag, error }` so the
 * test sees the typed error a failure carries.
 */
export default class ExternalHostWorker extends Cloudflare.Worker<ExternalHostWorker>()(
  "BunnyExternalHostWorker",
  { main: import.meta.url, compatibility: { flags: ["nodejs_compat"] } },
  Effect.gen(function* () {
    const zone = yield* Zone;
    const reader = yield* Bunny.Storage.ReadZone(zone);
    const writer = yield* Bunny.Storage.WriteZone(zone);
    const files = yield* Bunny.Storage.ReadWriteZone(zone);

    // An account-API binding written inline: read this one storage zone with
    // the host's scoped API key.
    const getZone = yield* Bunny.BunnyBindings.withCredentials(core.getStorageZone);
    const listPullZones = yield* Bunny.BunnyBindings.withCredentials(core.listPullZones);
    const bind = yield* Bunny.BunnyBindings.Bind;
    yield* bind`Test.GetStorageZone(${zone})`({
      permissions: ["StorageZone.Read"],
      resources: { storagezone: [zone.storageZoneId] },
    });
    const zoneId = yield* zone.storageZoneId;
    const zoneName = yield* zone.name;
    const zoneRegion = yield* zone.region;

    const respond = <A, E extends { readonly _tag: string }>(
      effect: Effect.Effect<A, E, RuntimeContext>,
    ) =>
      effect.pipe(
        Effect.flatMap((result) => HttpServerResponse.json({ ok: true, result })),
        Effect.catch((error) =>
          HttpServerResponse.json({ ok: false, tag: error._tag, error: String(error) }),
        ),
        Effect.catchCause((cause) =>
          HttpServerResponse.json(
            { ok: false, tag: "Defect", error: Cause.pretty(cause) },
            { status: 500 },
          ),
        ),
      );

    const text = (file: storage.DownloadFileResponse) =>
      Stream.mkString(Stream.decodeText(file.body));

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.url, "http://worker");
        const path = url.searchParams.get("path") ?? "external-host.txt";
        const body = url.searchParams.get("text") ?? "from-worker";
        const checksum = url.searchParams.get("checksum") ?? undefined;
        switch (url.pathname) {
          case "/read/list":
            return yield* respond(
              Effect.map(reader.listFiles(path), (objects) =>
                objects.map((object) => object.ObjectName),
              ),
            );
          case "/read/download":
            return yield* respond(Effect.flatMap(reader.downloadFile(path), text));
          case "/read/upload-with-bound-password":
            // The read binding's client can't write. Try with the credential
            // it bound, to prove the credential can't either.
            return yield* respond(
              Effect.gen(function* () {
                const runtime = yield* RuntimeContext;
                const password = yield* runtime.get<Redacted.Redacted<string>>(READ_PASSWORD_ENV);
                if (password === undefined || !Redacted.isRedacted(password)) {
                  return yield* Effect.die(new Error(`${READ_PASSWORD_ENV} is not a bound secret`));
                }
                const storageZoneName = yield* zoneName;
                const region = yield* zoneRegion;
                return yield* storage
                  .uploadFile({ storageZoneName, path, body })
                  .pipe(
                    Effect.provide(
                      Layer.mergeAll(
                        Bunny.storageCredentials({ password, region }),
                        FetchHttpClient.layer,
                      ),
                    ),
                  );
              }),
            );
          case "/write/upload":
            return yield* respond(writer.uploadFile(path, body, { checksum }));
          case "/write/delete":
            return yield* respond(writer.deleteFile(path));
          case "/readwrite/roundtrip":
            return yield* respond(
              Effect.gen(function* () {
                yield* files.uploadFile(path, body);
                const downloaded = yield* Effect.flatMap(files.downloadFile(path), text);
                const directory = path.slice(0, path.lastIndexOf("/") + 1);
                const listed = yield* files.listFiles(directory);
                yield* files.deleteFile(path);
                const after = yield* files.listFiles(directory);
                return {
                  downloaded,
                  listed: listed.map((object) => object.ObjectName),
                  after: after.map((object) => object.ObjectName),
                };
              }),
            );
          case "/account/zone":
            return yield* respond(
              Effect.gen(function* () {
                const id = yield* zoneId;
                const found = yield* getZone({ id });
                return { name: found.Name };
              }),
            );
          case "/account/pull-zones":
            // Outside the key's permissions.
            return yield* respond(
              Effect.map(listPullZones({ page: 1, perPage: 5 }), (page) => ({
                count: page.Items?.length,
              })),
            );
          default:
            return HttpServerResponse.text("ok");
        }
      }),
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Bunny.Storage.ReadZoneHttp,
        Bunny.Storage.WriteZoneHttp,
        Bunny.Storage.ReadWriteZoneHttp,
      ),
    ),
  ),
) {}
