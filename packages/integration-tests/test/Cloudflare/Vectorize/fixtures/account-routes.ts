import type * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

/**
 * Routes over the account-level Vectorize bindings, shared by the fixtures:
 *
 * - `POST /indexes/:name?dimensions=<n>` or `?preset=<preset>`:
 *   `WriteVectorize.createIndex` (32 dimensions, cosine, by default).
 * - `DELETE /indexes/:name`: `WriteVectorize.deleteIndex`.
 * - `GET /indexes` and `GET /indexes/:name`: `WriteVectorize`'s reads.
 * - `GET /metadata` and `GET /metadata/:name`: `ReadVectorize`'s.
 *
 * `getIndex` answers `null` when missing. A failure answers 500 with its
 * `_tag` and `message`.
 */
export const accountRoutes = (clients: {
  write: Cloudflare.Vectorize.WriteVectorizeClient;
  read?: Cloudflare.Vectorize.ReadVectorizeClient;
}) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest;
    const url = new URL(request.url, "http://placeholder");
    const [, area, name] = url.pathname.split("/");
    const reader =
      area === "indexes" ? clients.write : area === "metadata" ? clients.read : undefined;
    if (!reader) return HttpServerResponse.text("not found", { status: 404 });
    if (request.method === "GET") {
      return yield* HttpServerResponse.json(
        name ? ((yield* reader.getIndex(name)) ?? null) : yield* reader.listIndexes(),
      );
    }
    if (area !== "indexes" || !name) return HttpServerResponse.text("not found", { status: 404 });
    if (request.method === "DELETE") {
      yield* clients.write.deleteIndex(name);
      return yield* HttpServerResponse.json({ deleted: name });
    }
    const preset = url.searchParams.get("preset");
    return yield* HttpServerResponse.json(
      yield* clients.write.createIndex(
        name,
        preset
          ? { preset }
          : { dimensions: Number(url.searchParams.get("dimensions") ?? "32"), metric: "cosine" },
      ),
    );
  }).pipe(
    Effect.catch((error: { _tag: string; message?: string }) =>
      HttpServerResponse.json({ _tag: error._tag, message: error.message }, { status: 500 }),
    ),
  );
