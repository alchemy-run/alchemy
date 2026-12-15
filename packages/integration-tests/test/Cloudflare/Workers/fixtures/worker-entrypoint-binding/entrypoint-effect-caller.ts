import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { Target } from "./target.ts";

/** `Api`'s methods as the Effect client sees them. */
interface ApiShape {
  greet(name: string): Effect.Effect<string>;
}

/** `Admin`'s methods as the Effect client sees them. */
interface AdminShape {
  whoami(): Effect.Effect<string>;
}

/**
 * Effect Worker binding two named entrypoints of one plain Worker with
 * `bindWorker(target, { entrypoint })`. Neither `greet` nor `whoami` exists
 * on the target's default export, so an answer proves each binding reached
 * its class.
 *
 * GET /greet?name=foo  →  `Api.greet(name)`
 * GET /whoami          →  `Admin.whoami()`
 */
export default class EntrypointEffectCaller extends Cloudflare.Worker<EntrypointEffectCaller>()(
  "EntrypointEffectCaller",
  { main: import.meta.url },
  Effect.gen(function* () {
    const target = yield* Target();
    const api = yield* Cloudflare.Workers.bindWorker<ApiShape>(target, { entrypoint: "Api" });
    const admin = yield* Cloudflare.Workers.bindWorker<AdminShape>(target, { entrypoint: "Admin" });

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.url, "http://x");
        if (url.pathname === "/greet") {
          return HttpServerResponse.text(yield* api.greet(url.searchParams.get("name") ?? "world"));
        }
        if (url.pathname === "/whoami") {
          return HttpServerResponse.text(yield* admin.whoami());
        }
        return HttpServerResponse.text("effect caller up");
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.succeed(
            HttpServerResponse.text(`effect caller failed: ${String(cause)}`, { status: 500 }),
          ),
        ),
      ),
    };
  }),
) {}
