import type { ReadBucketClient } from "@alchemy.run/prisma/ReadBucket";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

/**
 * Shared read-side routes so every method of {@link ReadBucketClient}
 * (`get`, `head`, `list`, `presignGet`) is driven over `fetch`; `/get-json`
 * reads an object through `json()`. Returns
 * `undefined` when the path is not a read route so the caller can fall
 * through (used by the read-write fixtures).
 */
export const readRoutes = (store: ReadBucketClient, url: URL) =>
  Effect.gen(function* () {
    if (url.pathname === "/get") {
      const key = url.searchParams.get("key") ?? "";
      const offset = url.searchParams.get("offset");
      const length = url.searchParams.get("length");
      const object = yield* store
        .get(key, {
          range:
            offset === null
              ? undefined
              : { offset: Number(offset), length: length === null ? undefined : Number(length) },
        })
        .pipe(Effect.orDie);
      const value = object ? yield* object.text().pipe(Effect.orDie) : null;
      return yield* HttpServerResponse.json({
        value,
        contentType: object?.contentType ?? null,
        metadata: object?.metadata ?? null,
      });
    }
    if (url.pathname === "/get-json") {
      const key = url.searchParams.get("key") ?? "";
      const object = yield* store.get(key).pipe(Effect.orDie);
      const result = object
        ? yield* object.json<unknown>().pipe(
            Effect.map((value) => ({ ok: true, value })),
            Effect.catchTag("BucketError", (error) =>
              Effect.succeed({ ok: false, error: error.message }),
            ),
          )
        : { ok: false, error: "missing" };
      return yield* HttpServerResponse.json(result);
    }
    if (url.pathname === "/head") {
      const key = url.searchParams.get("key") ?? "";
      const object = yield* store.head(key).pipe(Effect.orDie);
      return yield* HttpServerResponse.json({
        exists: object !== null,
        size: object?.size ?? null,
      });
    }
    if (url.pathname === "/list") {
      const limit = url.searchParams.get("limit");
      const result = yield* store
        .list({
          prefix: url.searchParams.get("prefix") ?? undefined,
          delimiter: url.searchParams.get("delimiter") ?? undefined,
          cursor: url.searchParams.get("cursor") ?? undefined,
          limit: limit ? Number(limit) : undefined,
        })
        .pipe(Effect.orDie);
      return yield* HttpServerResponse.json({
        keys: result.objects.map((o) => o.key),
        delimitedPrefixes: result.delimitedPrefixes,
        truncated: result.truncated,
        cursor: result.truncated ? result.cursor : null,
      });
    }
    // The app mints the URL from its bound credentials and hands it back; the
    // test then fetches that URL directly, carrying no credentials of its own.
    if (url.pathname === "/presign-get") {
      const key = url.searchParams.get("key") ?? "";
      const expiresIn = url.searchParams.get("expiresIn");
      const contentType = url.searchParams.get("contentType");
      const contentDisposition = url.searchParams.get("contentDisposition");
      const presigned = yield* store
        .presignGet(key, {
          expiresIn: expiresIn ? Number(expiresIn) : undefined,
          ResponseContentType: contentType ?? undefined,
          ResponseContentDisposition: contentDisposition ?? undefined,
        })
        .pipe(Effect.orDie);
      return yield* HttpServerResponse.json(presigned);
    }
    return undefined;
  });
