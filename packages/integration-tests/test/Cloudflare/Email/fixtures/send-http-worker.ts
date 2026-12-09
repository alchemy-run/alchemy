import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

export const HttpSender = Cloudflare.Email.SendEmail("HttpSender");

/**
 * `Email.Send` over `SendHttp`, on a token the deploy mints, granted
 * `Email Sending Write` only. `GET /send?from=&to=` sends a short text email.
 * A failure answers 500 with its `_tag` and `message`.
 */
export default class SendHttpWorker extends Cloudflare.Worker<SendHttpWorker>()(
  "SendHttpWorker",
  { main: import.meta.filename, workersDev: true },
  Effect.gen(function* () {
    const email = yield* Cloudflare.Email.Send(HttpSender);
    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.url, "http://worker");
        if (url.pathname === "/send") {
          const sent = yield* email.send({
            from: url.searchParams.get("from") ?? "",
            to: url.searchParams.get("to") ?? "",
            subject: "alchemy SendHttp test",
            text: "Sent through Cloudflare.Email.SendHttp.",
          });
          return yield* HttpServerResponse.json(sent);
        }
        return HttpServerResponse.text("not found", { status: 404 });
      }).pipe(
        Effect.catch((error: { _tag: string; message?: string }) =>
          HttpServerResponse.json({ _tag: error._tag, message: error.message }, { status: 500 }),
        ),
      ),
    };
  }).pipe(Effect.provide(Cloudflare.Email.SendHttp)),
) {}
