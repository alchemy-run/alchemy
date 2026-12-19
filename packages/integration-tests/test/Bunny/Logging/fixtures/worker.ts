import * as Bunny from "@alchemy.run/bunny";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as logging from "@distilled.cloud/bunny/logging";
import * as originErrors from "@distilled.cloud/bunny/origin-errors";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

/**
 * The pull zone both bindings are bound to. Its origin does not resolve, so
 * every request through it is logged as a 502 and as an origin error.
 */
export const Zone = Bunny.CDN.PullZone("LoggingBindingsZone", {
  originUrl: "https://origin.invalid",
});

/** A second pull zone, which the host's key must not reach. */
export const OtherZone = Bunny.CDN.PullZone("LoggingBindingsOtherZone", {
  originUrl: "https://example.com",
});

/**
 * A Cloudflare Worker using the `Bunny.Logging` bindings on one pull zone.
 * One route per operation; each answers `{ ok, result }` or
 * `{ ok, tag, error }` so the test sees the typed error a failure carries.
 * The `/other/*` routes call the same operations with the host's key on the
 * second zone.
 */
export default class LoggingBindingsWorker extends Cloudflare.Worker<LoggingBindingsWorker>()(
  "BunnyLoggingBindingsWorker",
  { main: import.meta.url, compatibility: { flags: ["nodejs_compat"] } },
  Effect.gen(function* () {
    const zone = yield* Zone;
    const other = yield* OtherZone;

    const logs = yield* Bunny.Logging.ReadLogs(zone);
    const readOriginErrors = yield* Bunny.Logging.ReadOriginErrors(zone);

    // The same operations with the host's key and no injected zone.
    const rawListLogs = yield* Bunny.BunnyBindings.withCredentials(logging.listPullZoneLogs);
    const rawGetLog = yield* Bunny.BunnyBindings.withCredentials(logging.getPullZoneLog);
    const rawOriginErrors = yield* Bunny.BunnyBindings.withCredentials(
      originErrors.listOriginErrorLogs,
    );
    const otherId = yield* other.pullZoneId;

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

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.url, "http://worker");
        const date = url.searchParams.get("date") ?? "";
        const status = url.searchParams.get("status") ?? undefined;
        switch (url.pathname) {
          case "/logs/list":
            return yield* respond(
              Effect.map(logs.listLogs({ status, limit: 50 }), (page) => ({
                pullZoneId: page.query.pullZoneId,
                entries: (page.data ?? []).map((entry) => ({
                  path: entry.path,
                  statusCode: entry.statusCode,
                  pullZoneId: entry.pullZoneId,
                })),
              })),
            );
          case "/logs/day":
            return yield* respond(
              Effect.flatMap(logs.getLog({ date }), (log) =>
                Stream.mkString(Stream.decodeText(log.body)),
              ),
            );
          case "/origin-errors":
            return yield* respond(
              Effect.map(readOriginErrors({ dateTime: date }), (day) =>
                (day.logs ?? []).map((entry) => entry.labels),
              ),
            );
          case "/other/logs/list":
            return yield* respond(
              Effect.flatMap(otherId, (pullZoneId) =>
                Effect.map(rawListLogs({ pullZoneId }), (page) => page.pagination.returned),
              ),
            );
          case "/other/logs/day":
            return yield* respond(
              Effect.flatMap(otherId, (pullZoneId) =>
                Effect.map(rawGetLog({ pullZoneId, date }), (log) => log.contentType),
              ),
            );
          case "/other/origin-errors":
            return yield* respond(
              Effect.flatMap(otherId, (pullZoneId) =>
                Effect.map(
                  rawOriginErrors({ pullZoneId, dateTime: date }),
                  (day) => day.logs?.length,
                ),
              ),
            );
          default:
            return HttpServerResponse.text("ok");
        }
      }),
    };
  }).pipe(
    Effect.provide(Layer.mergeAll(Bunny.Logging.ReadLogsHttp, Bunny.Logging.ReadOriginErrorsHttp)),
  ),
) {}
