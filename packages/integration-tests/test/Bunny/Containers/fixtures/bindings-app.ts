// An Effect Magic Containers application using bunny.net bindings: the
// Containers bindings on a second application, and Edge Storage on a zone.
// This file is both the declaration the stack deploys and the program that
// runs in the container.
import * as Bunny from "@alchemy.run/bunny";
import * as containers from "@distilled.cloud/bunny/containers";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { Images, repository } from "./images.ts";

/** The bound application: a 3 MB public image that answers every request. */
export const Target = Bunny.Containers.Application("BindingsTarget", {
  image: "traefik/whoami:v1.10",
  endpoints: { web: { port: 80 } },
});

/** The bound storage zone. */
export const Files = Bunny.Storage.StorageZone("BindingsFiles", {});

/**
 * One route per operation; each answers `{ ok, result }` or
 * `{ ok, tag, error }` so the test sees the typed error a failure carries.
 */
export default class ContainersBindingsApp extends Bunny.Containers.Application<ContainersBindingsApp>()(
  "ContainersBindingsApp",
  Effect.gen(function* () {
    const repo = yield* repository("bindings-app");
    return { main: import.meta.url, registry: Images, push: { repository: repo } };
  }),
  Effect.gen(function* () {
    const target = yield* Target;
    const zone = yield* Files;
    const files = yield* Bunny.Storage.ReadWriteZone(zone);
    const logs = yield* Bunny.Containers.ReadLogs(target);
    const statistics = yield* Bunny.Containers.GetStatistics(target);
    const getOverview = yield* Bunny.Containers.GetOverview(target);
    const pods = yield* Bunny.Containers.Restart(target);
    const exec = yield* Bunny.Containers.Exec(target);

    // Outside the bindings' grant: the host's scoped key is limited to the
    // target, so the same call on any other application is refused.
    const overviewOf = yield* Bunny.BunnyBindings.withCredentials(
      containers.getApplicationOverview,
    );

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

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.url, "http://app");
        const param = (name: string) => url.searchParams.get(name) ?? "";
        switch (url.pathname) {
          case "/storage/upload":
            return yield* respond(files.uploadFile(param("path"), param("text")));
          case "/storage/download":
            return yield* respond(
              Effect.flatMap(files.downloadFile(param("path")), (file) =>
                Stream.mkString(Stream.decodeText(file.body)),
              ),
            );
          case "/logs":
            return yield* respond(
              Effect.map(logs.search({ source: ["Application"], limit: 50 }), (page) =>
                // `message` is `{ log, stream, time }`; `log` is the line written.
                (page.items ?? []).map((record) => (record.message as { log?: string }).log),
              ),
            );
          case "/logs/labels":
            return yield* respond(logs.labels());
          case "/logs/values":
            return yield* respond(logs.labelValues(param("label")));
          case "/statistics/charts":
            return yield* respond(
              statistics.charts({ fromDate: param("from"), granularity: "Hourly" }),
            );
          case "/statistics/usage":
            return yield* respond(statistics.usage());
          case "/overview":
            return yield* respond(getOverview());
          case "/restart":
            return yield* respond(Effect.as(pods.restart(), "restarted"));
          case "/recreate":
            return yield* respond(Effect.as(pods.recreatePod(param("pod")), "recreated"));
          case "/exec":
            return yield* respond(
              Effect.map(
                exec({ podName: param("pod"), containerName: param("container") }),
                // The token is a credential for the session: say only that it came.
                (session) => ({ url: session.url, hasToken: session.token !== undefined }),
              ),
            );
          case "/other/overview":
            return yield* respond(overviewOf({ appId: param("appId") }));
          default:
            return yield* json({ ok: true, result: "ready" });
        }
      }),
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Bunny.Storage.ReadWriteZoneHttp,
        Bunny.Containers.ReadLogsHttp,
        Bunny.Containers.GetStatisticsHttp,
        Bunny.Containers.GetOverviewHttp,
        Bunny.Containers.RestartHttp,
        Bunny.Containers.ExecHttp,
      ),
    ),
  ),
) {}
