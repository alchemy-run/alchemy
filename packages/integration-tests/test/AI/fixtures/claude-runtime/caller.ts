/**
 * A Function that holds none of the processes: each call to a session goes
 * to that session's microVM, with `InvokeAgentRuntime` as this Function's
 * role. It is granted nothing of the processes'.
 */
import * as Lambda from "@alchemy.run/aws/Lambda";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { Gitter, Pusher } from "../pushing.ts";
import ClaudeRuntimeSessions, { Coder } from "./program.ts";

export default class ClaudeRuntimeCaller extends Lambda.Function<ClaudeRuntimeCaller>()(
  "ClaudeRuntimeCaller",
  // One request waits for a whole turn of Claude Code.
  { main: import.meta.filename, functionUrl: true, timeout: Duration.minutes(5) },
  Effect.gen(function* () {
    const processes = {
      Coder: yield* Coder,
      Pusher: yield* Pusher,
      Gitter: yield* Gitter,
    };
    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.originalUrl);
        if (url.pathname === "/ping") return yield* HttpServerResponse.json({ ok: true });
        const [name, action] = url.pathname.slice(1).split("/");
        const process = processes[name as keyof typeof processes];
        if (process === undefined) return HttpServerResponse.text("not found", { status: 404 });
        const key = url.searchParams.get("session") ?? "";
        const session = process.get(key);

        if (action === "prompt") {
          return yield* HttpServerResponse.json(
            yield* session.prompt(url.searchParams.get("text") ?? ""),
          );
        }
        if (action === "history") {
          return yield* HttpServerResponse.json(yield* session.history({ take: 200 }));
        }
        if (action === "delete") {
          yield* process.delete(key);
          return yield* HttpServerResponse.json(yield* session.history());
        }
        return HttpServerResponse.text("not found", { status: 404 });
      }).pipe(
        // Answer with the failure, so a case can say what went wrong.
        Effect.catchCause((cause) =>
          Effect.succeed(HttpServerResponse.text(String(cause), { status: 500 })),
        ),
      ),
    };
  }).pipe(Effect.provide(ClaudeRuntimeSessions)),
) {}
