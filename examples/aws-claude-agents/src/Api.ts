import * as AWS from "@alchemy.run/aws";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { Engineer } from "./Engineer.process.ts";
import { Live } from "./Layers.ts";

export default class Api extends AWS.Lambda.Function<Api>()(
  "Api",
  {
    main: import.meta.url,
    functionUrl: true,
    // One request waits for a whole turn: a container start, then the model's steps.
    timeout: Duration.minutes(10),
  },
  Effect.gen(function* () {
    const engineer = yield* Engineer;

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.originalUrl);
        const session = engineer.get(url.searchParams.get("session") ?? "demo");

        if (url.pathname === "/ask") {
          return yield* HttpServerResponse.json(
            yield* session.prompt(url.searchParams.get("text") ?? "Say hello."),
          );
        }
        if (url.pathname === "/history") {
          return yield* HttpServerResponse.json(yield* session.history({ take: 200 }));
        }
        return HttpServerResponse.text("not found", { status: 404 });
      }).pipe(
        Effect.catchTag(
          ["TurnFailed", "TurnCancelled", "MaxTurnRequests", "HarnessError"],
          (error) => HttpServerResponse.json({ error: error.message }, { status: 502 }),
        ),
        Effect.orDie,
      ),
    };
  }).pipe(Effect.provide(Live)),
) {}
