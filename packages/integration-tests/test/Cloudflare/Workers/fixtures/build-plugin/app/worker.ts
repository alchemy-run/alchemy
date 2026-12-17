import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { buildInfo, graphql, swap } from "../plugins.ts";
import { Visits, VisitsLive } from "./counter.ts";
import { platform } from "./platform.ts";

// An app-shaped Effect Worker: a KV namespace, a Durable Object it hosts,
// and plugins from package-style factories that swap a module, load `.graphql`
// files, and transform code.
export default class BuildPluginAppWorker extends Cloudflare.Worker<BuildPluginAppWorker>()(
  "BuildPluginAppWorker",
  {
    main: import.meta.url,
    build: {
      input: {
        plugins: [
          swap("platform.ts", "platform.worker.ts"),
          graphql(),
          // Scoped to the app, as the plugin's own module is bundled too.
          buildInfo("app-build", /[\\/]app[\\/]/),
        ],
      },
    },
  },
  Effect.gen(function* () {
    const kv = yield* Cloudflare.KV.ReadWriteNamespace(
      yield* Cloudflare.KV.Namespace("BuildPluginAppKV"),
    );
    const visits = yield* Visits;
    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const routes = yield* Effect.promise(() => import("./routes.ts"));
        yield* kv.put("last", request.url).pipe(Effect.orDie);
        const last = yield* kv.get("last").pipe(Effect.orDie);
        const hits = yield* visits.getByName("app").hit();
        return yield* HttpServerResponse.json({
          platform: platform(),
          query: routes.query(),
          build: routes.build(),
          kv: last !== null,
          hits,
        });
      }),
    };
  }).pipe(Effect.provide([Cloudflare.KV.ReadWriteNamespaceBinding, VisitsLive])),
) {}
