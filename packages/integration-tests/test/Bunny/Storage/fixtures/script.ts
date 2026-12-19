// An Effect Edge Script using the Edge Storage bindings: bunny.net's own
// runtime as the host. This file is both the declaration the stack deploys
// and the program that runs at the edge.
import * as Bunny from "@alchemy.run/bunny";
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

export const Zone = Bunny.Storage.StorageZone("BindingsZone", {});

/** A second zone, which the host's scoped key must not reach. */
export const OtherZone = Bunny.Storage.StorageZone("BindingsOtherZone", {});

/** The env var `ReadZone` binds the zone's read-only password under. */
const READ_PASSWORD_ENV = "ALCHEMY_BUNNY_STORAGE_BindingsZone_READ_PASSWORD";

/**
 * One route per operation; each answers `{ ok, result }` or
 * `{ ok, tag, error }` so the test sees the typed error a failure carries.
 * The script is served through a pull zone: every answer is `no-store`.
 */
export default class StorageBindingsScript extends Bunny.Scripting.EdgeScript<StorageBindingsScript>()(
  "StorageBindingsScript",
  { main: import.meta.url },
  Effect.gen(function* () {
    const zone = yield* Zone;
    const reader = yield* Bunny.Storage.ReadZone(zone);
    const writer = yield* Bunny.Storage.WriteZone(zone);
    const files = yield* Bunny.Storage.ReadWriteZone(zone);
    const statistics = yield* Bunny.Storage.ReadStatistics(zone);

    // Account-API reads with the host's scoped key and no injected zone.
    const other = yield* OtherZone;
    const rawStatistics = yield* Bunny.BunnyBindings.withCredentials(core.getStorageZoneStatistics);
    const rawGetZone = yield* Bunny.BunnyBindings.withCredentials(core.getStorageZone);
    const zoneId = yield* zone.storageZoneId;
    const otherId = yield* other.storageZoneId;
    const zoneName = yield* zone.name;
    const zoneRegion = yield* zone.region;

    const json = (body: unknown, status = 200) =>
      HttpServerResponse.json(body, { status, headers: { "cache-control": "no-store" } });

    const respond = <A, E extends { readonly _tag: string }>(
      effect: Effect.Effect<A, E, RuntimeContext>,
    ) =>
      effect.pipe(
        Effect.flatMap((result) => json({ ok: true, result })),
        Effect.catch((error) => json({ ok: false, tag: error._tag, error: String(error) })),
        Effect.catchCause((cause) =>
          json({ ok: false, tag: "Defect", error: Cause.pretty(cause) }, 500),
        ),
      );

    const text = (file: storage.DownloadFileResponse) =>
      Stream.mkString(Stream.decodeText(file.body));

    const names = (objects: ReadonlyArray<storage.StorageObject>) =>
      objects.map((object) => object.ObjectName);

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.url, "http://script");
        const path = url.searchParams.get("path") ?? "script.txt";
        const body = url.searchParams.get("text") ?? "from-script";
        const checksum = url.searchParams.get("checksum") ?? undefined;
        switch (url.pathname) {
          case "/read/list":
            return yield* respond(Effect.map(reader.listFiles(path), names));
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
          case "/readwrite/list":
            return yield* respond(Effect.map(files.listFiles(path), names));
          case "/readwrite/download":
            return yield* respond(Effect.flatMap(files.downloadFile(path), text));
          case "/readwrite/upload":
            return yield* respond(files.uploadFile(path, body, { checksum }));
          case "/readwrite/delete":
            return yield* respond(files.deleteFile(path));
          case "/statistics":
            return yield* respond(statistics.getStatistics());
          case "/statistics/egress":
            return yield* respond(
              statistics.getEgressStatistics({
                dateFrom: url.searchParams.get("from") ?? undefined,
                dateTo: url.searchParams.get("to") ?? undefined,
                hourly: url.searchParams.get("hourly") === "true",
              }),
            );
          case "/other/statistics":
            return yield* respond(Effect.flatMap(otherId, (id) => rawStatistics({ id })));
          case "/zone/read":
            // The bound zone's settings and passwords: outside the key's permission.
            return yield* respond(
              Effect.flatMap(zoneId, (id) =>
                Effect.map(rawGetZone({ id }), (found) => ({ name: found.Name })),
              ),
            );
          default:
            return yield* json({ ok: true, result: "ready" });
        }
      }),
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Bunny.Storage.ReadZoneHttp,
        Bunny.Storage.WriteZoneHttp,
        Bunny.Storage.ReadWriteZoneHttp,
        Bunny.Storage.ReadStatisticsHttp,
      ),
    ),
  ),
) {}
