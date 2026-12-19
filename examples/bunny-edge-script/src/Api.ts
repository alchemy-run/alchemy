// An Effect Edge Script: this file is both the declaration the stack deploys
// and the program that runs at the edge.
import * as Bunny from "@alchemy.run/bunny";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Stream from "effect/Stream";

export const Files = Bunny.Storage.StorageZone("Files", {});

// The script is served through a pull zone: nothing it answers is cached.
const headers = { "cache-control": "no-store" };

export default class Api extends Bunny.Scripting.EdgeScript<Api>()(
  "Api",
  { main: import.meta.url },
  Effect.gen(function* () {
    // Construction: binds the zone's password into the script as a secret.
    const zone = yield* Files;
    const files = yield* Bunny.Storage.ReadWriteZone(zone);

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const { pathname } = new URL(request.url, "http://script");
        if (!pathname.startsWith("/files/") || pathname.endsWith("/")) {
          return HttpServerResponse.text("PUT or GET /files/<name>", { headers });
        }
        const path = pathname.slice("/files/".length);

        if (request.method === "PUT") {
          const body = yield* request.text;
          yield* files.uploadFile(path, body);
          return yield* HttpServerResponse.json(
            { path, bytes: body.length },
            { status: 201, headers },
          );
        }

        return yield* files.downloadFile(path).pipe(
          Effect.flatMap((file) => Stream.mkString(Stream.decodeText(file.body))),
          Effect.map((text) => HttpServerResponse.text(text, { headers })),
          Effect.catchTag("ObjectNotFound", () =>
            Effect.succeed(HttpServerResponse.text("not found", { status: 404, headers })),
          ),
        );
      }).pipe(Effect.orDie),
    };
  }).pipe(Effect.provide(Bunny.Storage.ReadWriteZoneHttp)),
) {}
