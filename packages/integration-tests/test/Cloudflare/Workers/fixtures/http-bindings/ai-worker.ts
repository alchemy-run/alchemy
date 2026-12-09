import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

/**
 * `Workers.AI` over `AIHttp`, on a token the deploy mints, granted
 * `Workers AI Read` only. `GET /run` runs a small text model; `GET /models`
 * lists text-generation models. A failure answers 500 with its `_tag` and
 * `message`.
 */
export default class AIHttpWorker extends Cloudflare.Worker<AIHttpWorker>()(
  "AIHttpWorker",
  { main: import.meta.filename, workersDev: true },
  Effect.gen(function* () {
    const ai = yield* Cloudflare.Workers.AI();
    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.url, "http://worker");
        if (url.pathname === "/run") {
          return yield* HttpServerResponse.json(
            yield* ai.run("@cf/meta/llama-3.3-70b-instruct-fp8-fast", {
              prompt: "Reply with the single word: pong",
            }),
          );
        }
        if (url.pathname === "/models") {
          return yield* HttpServerResponse.json(yield* ai.models({ task: "Text Generation" }));
        }
        return HttpServerResponse.text("not found", { status: 404 });
      }).pipe(
        Effect.catch((error: { _tag: string; message?: string }) =>
          HttpServerResponse.json({ _tag: error._tag, message: error.message }, { status: 500 }),
        ),
      ),
    };
  }).pipe(Effect.provide(Cloudflare.Workers.AIHttp)),
) {}
