import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

/**
 * Whether the calling code runs in the isolate's global scope: Workers
 * refuse to set a timer there, and allow it while serving an event.
 */
export const inGlobalScope = Effect.sync(() => {
  try {
    clearTimeout(setTimeout(() => {}, 0));
    return false;
  } catch {
    return true;
  }
});

/**
 * A Worker constructed at isolate startup: its Construction does no I/O, so
 * it completes while the entry module evaluates.
 */
export default class StartupWorker extends Cloudflare.Worker<StartupWorker>()(
  "StartupWorker",
  {
    main: import.meta.url,
    prewarm: true,
  },
  Effect.gen(function* () {
    const constructedAtStartup = yield* inGlobalScope;
    return {
      fetch: Effect.gen(function* () {
        return yield* HttpServerResponse.json({
          constructedAtStartup,
          servedAtStartup: yield* inGlobalScope,
        });
      }),
    };
  }),
) {}
