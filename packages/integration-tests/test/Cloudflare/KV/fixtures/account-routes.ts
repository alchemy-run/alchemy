import type * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Schema from "effect/Schema";

/**
 * Routes over the account-level KV bindings, shared by the fixtures:
 *
 * - `POST /namespaces/:title[?jurisdiction=eu|fedramp|us]`:
 *   `WriteStorage.createNamespace`.
 * - `DELETE /namespaces/:id`: `WriteStorage.deleteNamespace`.
 * - `GET /namespaces` and `GET /namespaces/:id`: `WriteStorage`'s reads.
 * - `GET /metadata` and `GET /metadata/:id`: `ReadStorageMetadata`'s.
 *
 * `getNamespace` answers `null` when missing. A failure answers 500 with its
 * `_tag` and `message`.
 */
/** Every jurisdiction Cloudflare lets a namespace be created in. */
const Jurisdiction = Schema.Literals(["eu", "fedramp", "us"]);

export const accountRoutes = (clients: {
  write: Cloudflare.KV.WriteStorageClient;
  metadata?: Cloudflare.KV.ReadStorageMetadataClient;
}) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest;
    const url = new URL(request.url, "http://placeholder");
    const [, area, key] = url.pathname.split("/");
    const read =
      area === "namespaces" ? clients.write : area === "metadata" ? clients.metadata : undefined;
    if (!read) return HttpServerResponse.text("not found", { status: 404 });
    if (request.method === "GET") {
      return yield* HttpServerResponse.json(
        key ? ((yield* read.getNamespace(key)) ?? null) : yield* read.listNamespaces(),
      );
    }
    if (area !== "namespaces" || !key) return HttpServerResponse.text("not found", { status: 404 });
    if (request.method === "DELETE") {
      yield* clients.write.deleteNamespace(key);
      return yield* HttpServerResponse.json({ deleted: key });
    }
    const jurisdiction = url.searchParams.get("jurisdiction");
    return yield* HttpServerResponse.json(
      yield* clients.write.createNamespace(
        decodeURIComponent(key),
        jurisdiction
          ? { jurisdiction: yield* Schema.decodeUnknownEffect(Jurisdiction)(jurisdiction) }
          : undefined,
      ),
    );
  }).pipe(
    Effect.catch((error: { _tag: string; message?: string }) =>
      HttpServerResponse.json({ _tag: error._tag, message: error.message }, { status: 500 }),
    ),
  );
