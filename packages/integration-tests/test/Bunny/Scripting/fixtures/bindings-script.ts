// An Effect Edge Script using the Edge Scripting bindings on a second
// script. This file is both the declaration the stack deploys and the
// program that runs at the edge.
import * as Bunny from "@alchemy.run/bunny";
import * as scripting from "@distilled.cloud/bunny/scripting";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";

/** The bound script. `main` is relative to where the deploy runs. */
export const Target = Bunny.Scripting.EdgeScript("BindingsTarget", {
  main: "test/Bunny/Scripting/fixtures/log-target.ts",
});

/**
 * One route per operation; each answers `{ ok, result }` or
 * `{ ok, tag, error }` so the test sees the typed error a failure carries.
 */
export default class ScriptingBindingsScript extends Bunny.Scripting.EdgeScript<ScriptingBindingsScript>()(
  "ScriptingBindingsScript",
  { main: import.meta.url },
  Effect.gen(function* () {
    const target = yield* Target;
    const getStatistics = yield* Bunny.Scripting.GetStatistics(target);
    const listLogs = yield* Bunny.Scripting.ListLogs(target);

    // Outside the bindings' grant: the host's scoped key may read the
    // target's statistics and logs, not its settings.
    const getScript = yield* Bunny.BunnyBindings.withCredentials(scripting.getEdgeScript);
    const targetId = yield* target.scriptId;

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
        const url = new URL(request.url, "http://script");
        const date = url.searchParams.get("date") ?? undefined;
        switch (url.pathname) {
          case "/statistics":
            return yield* respond(
              getStatistics({
                dateFrom: url.searchParams.get("from") ?? undefined,
                dateTo: url.searchParams.get("to") ?? undefined,
                hourly: url.searchParams.has("hourly"),
              }),
            );
          case "/logs":
            return yield* respond(
              Effect.map(listLogs({ date, order: "desc", logsToReturn: 50 }), (page) =>
                // `log` is the runtime's JSON line; `message` is what was logged.
                (page.logs ?? []).map(
                  (entry) => (JSON.parse(entry.log ?? "{}") as { message?: string }).message,
                ),
              ),
            );
          case "/account/script":
            return yield* respond(
              Effect.gen(function* () {
                const id = yield* targetId;
                const found = yield* getScript({ id });
                return { name: found.Name };
              }),
            );
          default:
            return yield* json({ ok: true, result: "ready" });
        }
      }),
    };
  }).pipe(
    Effect.provide(Layer.mergeAll(Bunny.Scripting.GetStatisticsHttp, Bunny.Scripting.ListLogsHttp)),
  ),
) {}
