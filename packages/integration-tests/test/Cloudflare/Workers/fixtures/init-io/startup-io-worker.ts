import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { inGlobalScope } from "./startup-worker.ts";

/**
 * A Worker asked to construct at startup whose Construction fetches: the
 * fetch is refused at startup, so Construction runs on the first event.
 */
export default class StartupIOWorker extends Cloudflare.Worker<StartupIOWorker>()(
  "StartupIOWorker",
  {
    main: import.meta.url,
    prewarm: true,
  },
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const trace = yield* client
      .get("https://www.cloudflare.com/cdn-cgi/trace")
      .pipe(Effect.flatMap((response) => response.text));
    const constructedAtStartup = yield* inGlobalScope;
    return {
      fetch: Effect.gen(function* () {
        return yield* HttpServerResponse.json({
          constructedAtStartup,
          hasUag: trace.includes("uag="),
        });
      }),
    };
  }).pipe(Effect.orDie),
) {}
