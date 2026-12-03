import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

/**
 * A Worker that makes D1 databases at runtime, scoped `tenants`.
 *
 * - `POST /databases/:name?clone=<databaseId>`: `create`.
 * - `GET /databases/:name`: `get` (`null` when missing).
 * - `GET /databases`: `list`.
 * - `DELETE /databases/:name`: `delete`.
 *
 * A failure answers 500 with its `_tag` and `message`.
 */
export default class ManageDatabasesWorker extends Cloudflare.Worker<ManageDatabasesWorker>()(
  "ManageDatabasesWorker",
  { main: import.meta.filename, workersDev: true },
  Effect.gen(function* () {
    const databases = yield* Cloudflare.D1.ManageDatabases("tenants");

    const route = Effect.gen(function* () {
      const request = yield* HttpServerRequest;
      const url = new URL(request.url, "http://placeholder");
      const [, area, name] = url.pathname.split("/");
      if (area !== "databases") return HttpServerResponse.text("not found", { status: 404 });
      if (!name) return yield* HttpServerResponse.json(yield* databases.list());
      if (request.method === "POST") {
        const clone = url.searchParams.get("clone");
        return yield* HttpServerResponse.json(
          yield* databases.create(name, clone ? { clone: { databaseId: clone } } : {}),
        );
      }
      if (request.method === "DELETE") {
        yield* databases.delete(name);
        return yield* HttpServerResponse.json({ deleted: name });
      }
      return yield* HttpServerResponse.json((yield* databases.get(name)) ?? null);
    });

    return {
      fetch: route.pipe(
        Effect.catch((error: { _tag: string; message?: string }) =>
          HttpServerResponse.json({ _tag: error._tag, message: error.message }, { status: 500 }),
        ),
      ),
    };
  }).pipe(Effect.provide(Cloudflare.D1.ManageDatabasesHttp)),
) {}
