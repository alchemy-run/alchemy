import * as AI from "@alchemy.run/ai";
import { Worker } from "@alchemy.run/cloudflare/Workers/Worker";
import { AuthorizationError, Models } from "@alchemy.run/nanocode";
import { Agent } from "@alchemy.run/nanocode/Cloudflare/Agent";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as Response from "effect/http/HttpServerResponse";
import * as Redacted from "effect/Redacted";

class Notebook extends AI.Process<Notebook>()("Notebook", {}) {}
class Bearer extends Context.Service<Bearer, Redacted.Redacted<string>>()("SaaS/Bearer") {}
export const assistant = Agent("Assistant", {
  authority: Worker.ref("Authority"),
  model: Models.claude["claude-haiku-5-5"],
  models: [Models.claude["claude-sonnet-5-5"]],
  deleteSessions: true,
});
const sessions = assistant.sessions(Notebook, {
  credential: Effect.flatMap(Effect.serviceOption(Bearer), (value) =>
    value._tag === "Some"
      ? Effect.succeed(value.value)
      : Effect.fail(new AuthorizationError({ message: "Missing bearer" })),
  ),
});
export default class Api extends Worker<Api>()(
  "NotebookApi",
  { main: import.meta.url },
  Effect.gen(function* () {
    const notebook = yield* Notebook;
    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const token = /^Bearer (\S+)$/i.exec(request.headers.authorization ?? "")?.[1];
        if (!token) return Response.empty({ status: 401 });
        const key = /^\/notes\/([a-zA-Z0-9_-]+)$/.exec(
          new URL(request.url, "https://api").pathname,
        )?.[1];
        if (!key) return Response.empty({ status: 404 });
        const note = notebook.get(key);
        return yield* Effect.gen(function* () {
          if (request.method === "GET") return yield* Response.json(yield* note.history());
          if (request.method === "DELETE") {
            yield* notebook.delete(key);
            return Response.empty({ status: 204 });
          }
          if (request.method !== "POST") return Response.empty({ status: 405 });
          const requestId = request.headers["idempotency-key"];
          if (!requestId) return Response.text("Supply an Idempotency-Key header", { status: 400 });
          return yield* Response.json(yield* note.prompt(yield* request.text, { requestId }));
        }).pipe(Effect.provideService(Bearer, Redacted.make(token)));
      }).pipe(
        Effect.catchTag("HarnessError", (error) =>
          Effect.succeed(
            Response.empty({ status: error.cause instanceof AuthorizationError ? 401 : 502 }),
          ),
        ),
        Effect.orDie,
      ),
    };
  }).pipe(Effect.provide(sessions)),
) {}
