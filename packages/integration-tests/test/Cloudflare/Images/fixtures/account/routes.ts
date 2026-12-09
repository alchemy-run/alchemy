import type * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

/**
 * Routes over the account-level Images bindings:
 *
 * - `GET /images` and `GET /images/:id`: `listImages`, `getImage` (`null` when
 *   missing).
 * - `POST /uploads`: `createDirectUpload`.
 * - `DELETE /images/:id`: `deleteImage`.
 *
 * A failure answers 500 with its `_tag`, `message` and `code`.
 */
export const imagesRoutes = (
  read: Cloudflare.Images.ReadImagesMetadataClient,
  write?: Cloudflare.Images.WriteImagesClient,
) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest;
    const url = new URL(request.url, "http://worker");
    const [, area, key] = url.pathname.split("/");
    if (area === "images" && request.method === "GET") {
      return yield* HttpServerResponse.json(
        key ? ((yield* read.getImage(key)) ?? null) : yield* read.listImages(),
      );
    }
    if (!write) return HttpServerResponse.text("not found", { status: 404 });
    if (area === "uploads" && request.method === "POST") {
      return yield* HttpServerResponse.json(yield* write.createDirectUpload());
    }
    if (area === "images" && key && request.method === "DELETE") {
      yield* write.deleteImage(key);
      return yield* HttpServerResponse.json({ deleted: key });
    }
    return HttpServerResponse.text("not found", { status: 404 });
  }).pipe(
    Effect.catch((error: { _tag: string; message?: string; code?: number }) =>
      HttpServerResponse.json(
        { _tag: error._tag, message: error.message, code: error.code },
        { status: 500 },
      ),
    ),
  );
