import type * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

/**
 * Routes over `WriteR2`, shared by the fixtures. Each takes
 * `?jurisdiction=<j>`:
 *
 * - `POST /buckets/:name`: `createBucket`.
 * - `DELETE /buckets/:name`: `deleteBucket`.
 * - `GET /buckets/:name`: `getBucket` (`null` when missing).
 * - `GET /buckets?nameContains=<s>`: `listBuckets`.
 *
 * A failure answers 500 with its `_tag` and `message`.
 */
export const accountRoutes = (r2: Cloudflare.R2.WriteR2Client) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest;
    const url = new URL(request.url, "http://placeholder");
    const [, area, name] = url.pathname.split("/");
    if (area !== "buckets") return HttpServerResponse.text("not found", { status: 404 });
    const jurisdiction = (url.searchParams.get("jurisdiction") ?? undefined) as
      | Cloudflare.R2.Bucket.Jurisdiction
      | undefined;
    if (!name) {
      return yield* HttpServerResponse.json(
        yield* r2.listBuckets({
          jurisdiction,
          nameContains: url.searchParams.get("nameContains") ?? undefined,
        }),
      );
    }
    if (request.method === "GET") {
      return yield* HttpServerResponse.json((yield* r2.getBucket(name, { jurisdiction })) ?? null);
    }
    if (request.method === "DELETE") {
      yield* r2.deleteBucket(name, { jurisdiction });
      return yield* HttpServerResponse.json({ deleted: name });
    }
    return yield* HttpServerResponse.json(yield* r2.createBucket(name, { jurisdiction }));
  }).pipe(
    Effect.catch((error: { _tag: string; message?: string }) =>
      HttpServerResponse.json({ _tag: error._tag, message: error.message }, { status: 500 }),
    ),
  );
