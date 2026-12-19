/**
 * The front of the Claude cluster suite: a Lambda Function that reaches the
 * Teller's sessions through the pool's gateway. It runs none of them, and
 * is granted nothing of theirs.
 */
import * as Lambda from "@alchemy.run/aws/Lambda";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import ClaudeClusterLive, { Teller } from "./live.ts";
import NotesLive, { Notes } from "./notes.ts";

export default class ClaudeClusterFront extends Lambda.Function<ClaudeClusterFront>()(
  "ClaudeClusterFront",
  // A route waits for a whole turn.
  { main: import.meta.url, functionUrl: true, timeout: Duration.minutes(3) },
  Effect.gen(function* () {
    const teller = yield* Teller;
    const notes = yield* Notes;
    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.originalUrl);
        const [, action, raw] = url.pathname.split("/");
        const key = decodeURIComponent(raw ?? "");
        if (action === "ask") {
          return yield* HttpServerResponse.json(
            yield* teller.get(key).prompt(url.searchParams.get("text") ?? ""),
          );
        }
        if (action === "note") {
          const wrote = yield* (yield* notes.getByName(key)).Write({
            text: url.searchParams.get("text") ?? "",
          });
          return yield* HttpServerResponse.json({ text: wrote });
        }
        if (action === "delete") {
          yield* teller.delete(key);
          return yield* HttpServerResponse.json({ deleted: true });
        }
        return yield* HttpServerResponse.json({ ready: true });
      }).pipe(
        // Answer with the failure, so a case can say what went wrong.
        Effect.catchCause((cause) =>
          Effect.succeed(HttpServerResponse.text(String(cause), { status: 500 })),
        ),
      ),
    };
  }).pipe(Effect.provide(Layer.mergeAll(ClaudeClusterLive, NotesLive))),
) {}
