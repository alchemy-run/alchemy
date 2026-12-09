import type * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

/**
 * Routes over the account-level Pipelines bindings:
 *
 * - `GET /streams?name=` and `GET /streams/:id`: `listStreams`, `getStream`
 *   (`null` when missing).
 * - `POST /streams/:name`: `createStream`.
 * - `DELETE /streams/:id`: `deleteStream`.
 *
 * A failure answers 500 with its `_tag` and `message`.
 */
export const pipelinesRoutes = (
  read: Cloudflare.Pipelines.ReadPipelinesClient,
  write?: Cloudflare.Pipelines.WritePipelinesClient,
) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest;
    const url = new URL(request.url, "http://worker");
    const [, area, key] = url.pathname.split("/");
    if (area !== "streams") return HttpServerResponse.text("not found", { status: 404 });
    if (request.method === "GET") {
      return yield* HttpServerResponse.json(
        key
          ? ((yield* read.getStream(key)) ?? null)
          : yield* read.listStreams({ name: url.searchParams.get("name") ?? undefined }),
      );
    }
    if (!write || !key) return HttpServerResponse.text("not found", { status: 404 });
    if (request.method === "DELETE") {
      yield* write.deleteStream(key);
      return yield* HttpServerResponse.json({ deleted: key });
    }
    return yield* HttpServerResponse.json(yield* write.createStream(key));
  }).pipe(
    Effect.catch((error: { _tag: string; message?: string }) =>
      HttpServerResponse.json({ _tag: error._tag, message: error.message }, { status: 500 }),
    ),
  );
