import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

/**
 * `Browser` over `BrowserHttp`, on a token the deploy mints, granted
 * `Browser Rendering Write` only. `GET /markdown?url=` renders a page to
 * Markdown. A failure answers 500 with its `_tag` and `message`.
 */
export default class BrowserHttpWorker extends Cloudflare.Worker<BrowserHttpWorker>()(
  "BrowserHttpWorker",
  { main: import.meta.filename, workersDev: true },
  Effect.gen(function* () {
    const browser = yield* Cloudflare.Browser("BROWSER");
    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.url, "http://worker");
        if (url.pathname === "/markdown") {
          const { result } = yield* browser.markdown({
            url: url.searchParams.get("url") ?? "https://example.com",
          });
          return yield* HttpServerResponse.json({ markdown: result });
        }
        return HttpServerResponse.text("not found", { status: 404 });
      }).pipe(
        Effect.catch((error: { _tag: string; message?: string }) =>
          HttpServerResponse.json({ _tag: error._tag, message: error.message }, { status: 500 }),
        ),
      ),
    };
  }).pipe(Effect.provide(Cloudflare.Workers.BrowserHttp)),
) {}
