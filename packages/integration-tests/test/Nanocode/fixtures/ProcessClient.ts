import { RemoteDurableObjectSessions } from "@alchemy.run/ai/Cloudflare";
import { Worker } from "@alchemy.run/cloudflare/Workers/Worker";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { Notebook } from "./ProcessTag.ts";

export default class Client extends Worker<Client>()(
  "NotebookApi",
  { main: import.meta.url },
  Effect.gen(function* () {
    const book = yield* Notebook;
    return {
      fetch: Effect.gen(function* () {
        const session = book.get("one");
        const request = yield* HttpServerRequest;
        if (request.headers.upgrade === "websocket") return yield* session.serve(request);
        const answer = yield* session.prompt("first-marker", { requestId: "initial" });
        return yield* HttpServerResponse.json({
          text: answer.text,
          count: (yield* session.history()).items.length,
        });
      }).pipe(Effect.orDie),
    };
  }).pipe(Effect.provide(RemoteDurableObjectSessions(Notebook, Worker.ref("NotebookHost")))),
) {}
