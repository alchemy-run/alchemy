import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { PrivateImageObject } from "./object.ts";

export default class PrivateImageWorker extends Cloudflare.Worker<PrivateImageWorker>()(
  "PrivateImageWorker",
  {
    main: import.meta.url,
  },
  Effect.gen(function* () {
    const objects = yield* PrivateImageObject;

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        if (new URL(request.url, "http://x").pathname === "/hello") {
          return HttpServerResponse.text(yield* objects.getByName("default").hello());
        }
        return HttpServerResponse.text("ok");
      }).pipe(
        Effect.catchTag("HttpClientError", (err) =>
          Effect.succeed(HttpServerResponse.text(err.message, { status: 500 })),
        ),
      ),
    };
  }),
) {}
