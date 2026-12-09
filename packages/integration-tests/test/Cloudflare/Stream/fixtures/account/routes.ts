import type * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

/**
 * Routes over the account-level Stream bindings:
 *
 * - `GET /videos` and `GET /videos/:id`: `listVideos`, `getVideo` (`null` when
 *   missing).
 * - `POST /uploads`: `createDirectUpload` for videos up to 60 s.
 * - `DELETE /videos/:id`: `deleteVideo`.
 *
 * A failure answers 500 with its `_tag` and `message`.
 */
export const streamRoutes = (
  read: Cloudflare.Stream.ReadStreamMetadataClient,
  write?: Cloudflare.Stream.WriteStreamClient,
) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest;
    const url = new URL(request.url, "http://worker");
    const [, area, key] = url.pathname.split("/");
    if (area === "videos" && request.method === "GET") {
      return yield* HttpServerResponse.json(
        key ? ((yield* read.getVideo(key)) ?? null) : yield* read.listVideos(),
      );
    }
    if (!write) return HttpServerResponse.text("not found", { status: 404 });
    if (area === "uploads" && request.method === "POST") {
      return yield* HttpServerResponse.json(
        yield* write.createDirectUpload({ maxDurationSeconds: 60 }),
      );
    }
    if (area === "videos" && key && request.method === "DELETE") {
      yield* write.deleteVideo(key);
      return yield* HttpServerResponse.json({ deleted: key });
    }
    return HttpServerResponse.text("not found", { status: 404 });
  }).pipe(
    Effect.catch((error: { _tag: string; message?: string }) =>
      HttpServerResponse.json({ _tag: error._tag, message: error.message }, { status: 500 }),
    ),
  );
