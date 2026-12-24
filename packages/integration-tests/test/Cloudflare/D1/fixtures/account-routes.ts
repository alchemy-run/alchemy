import type * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

/**
 * Routes over the account-level D1 bindings, shared by the fixtures:
 *
 * - `POST /databases/:name`: `WriteD1.createDatabase`.
 * - `POST /databases/:id/clone?from=<databaseId>`: `WriteD1.cloneDatabase`.
 * - `DELETE /databases/:id`: `WriteD1.deleteDatabase`.
 * - `GET /databases?name=<filter>` and `GET /databases/:id`: `WriteD1`'s reads.
 * - `GET /metadata?name=<filter>` and `GET /metadata/:id`: `ReadD1Metadata`'s.
 *
 * `getDatabase` answers `null` when missing. A failure answers 500 with its
 * `_tag` and `message`.
 */
export const accountRoutes = (clients: {
  write: Cloudflare.D1.WriteD1Client;
  metadata?: Cloudflare.D1.ReadD1MetadataClient;
}) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest;
    const url = new URL(request.url, "http://placeholder");
    const [, area, id, action] = url.pathname.split("/");
    const read =
      area === "databases" ? clients.write : area === "metadata" ? clients.metadata : undefined;
    if (!read) return HttpServerResponse.text("not found", { status: 404 });
    if (request.method === "GET") {
      return yield* HttpServerResponse.json(
        id
          ? ((yield* read.getDatabase(id)) ?? null)
          : yield* read.listDatabases({ name: url.searchParams.get("name") ?? undefined }),
      );
    }
    if (area !== "databases" || !id) return HttpServerResponse.text("not found", { status: 404 });
    if (request.method === "DELETE") {
      yield* clients.write.deleteDatabase(id);
      return yield* HttpServerResponse.json({ deleted: id });
    }
    if (action === "clone") {
      yield* clients.write.cloneDatabase({
        sourceDatabaseId: url.searchParams.get("from") ?? "",
        targetDatabaseId: id,
      });
      return yield* HttpServerResponse.json({ cloned: id });
    }
    return yield* HttpServerResponse.json(yield* clients.write.createDatabase(id));
  }).pipe(
    Effect.catch((error: { _tag: string; message?: string }) =>
      HttpServerResponse.json({ _tag: error._tag, message: error.message }, { status: 500 }),
    ),
  );
