import type * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

/**
 * Routes over the account-level R2 bindings, shared by the fixtures. Each
 * takes `?jurisdiction=<j>`:
 *
 * - `POST /buckets/:name`: `WriteWorkersR2Storage.createBucket`.
 * - `DELETE /buckets/:name`: `WriteWorkersR2Storage.deleteBucket`.
 * - `GET /buckets?nameContains=<s>` and `GET /buckets/:name`: `WriteWorkersR2Storage`'s reads.
 * - `GET /storage?nameContains=<s>` and `GET /storage/:name`: `ReadWorkersR2Storage`'s.
 *
 * `getBucket` answers `null` when missing. A failure answers 500 with its
 * `_tag` and `message`.
 */
export const accountRoutes = (clients: {
  write: Cloudflare.R2.WriteWorkersR2StorageClient;
  read?: Cloudflare.R2.ReadWorkersR2StorageClient;
}) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest;
    const url = new URL(request.url, "http://placeholder");
    const [, area, name] = url.pathname.split("/");
    const read = area === "buckets" ? clients.write : area === "storage" ? clients.read : undefined;
    if (!read) return HttpServerResponse.text("not found", { status: 404 });
    const jurisdiction = (url.searchParams.get("jurisdiction") ?? undefined) as
      | Cloudflare.R2.Bucket.Jurisdiction
      | undefined;
    if (request.method === "GET") {
      return yield* HttpServerResponse.json(
        name
          ? ((yield* read.getBucket(name, { jurisdiction })) ?? null)
          : yield* read.listBuckets({
              jurisdiction,
              nameContains: url.searchParams.get("nameContains") ?? undefined,
            }),
      );
    }
    if (area !== "buckets" || !name) return HttpServerResponse.text("not found", { status: 404 });
    if (request.method === "DELETE") {
      yield* clients.write.deleteBucket(name, { jurisdiction });
      return yield* HttpServerResponse.json({ deleted: name });
    }
    return yield* HttpServerResponse.json(
      yield* clients.write.createBucket(name, { jurisdiction }),
    );
  }).pipe(
    Effect.catch((error: { _tag: string; message?: string }) =>
      HttpServerResponse.json({ _tag: error._tag, message: error.message }, { status: 500 }),
    ),
  );
