import type * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

/**
 * Routes over the account-level Queues bindings, shared by the fixtures:
 *
 * - `POST /queues/:name`: `WriteQueues.createQueue`.
 * - `DELETE /queues/:id`: `WriteQueues.deleteQueue`.
 * - `GET /queues` and `GET /queues/:id`: `WriteQueues`'s reads.
 * - `GET /metadata` and `GET /metadata/:id`: `ReadQueuesMetadata`'s.
 *
 * `getQueue` answers `null` when missing. A failure answers 500 with its
 * `_tag` and `message`.
 */
export const accountRoutes = (clients: {
  write: Cloudflare.Queues.WriteQueuesClient;
  metadata?: Cloudflare.Queues.ReadQueuesMetadataClient;
}) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest;
    const url = new URL(request.url, "http://placeholder");
    const [, area, key] = url.pathname.split("/");
    const read =
      area === "queues" ? clients.write : area === "metadata" ? clients.metadata : undefined;
    if (!read) return HttpServerResponse.text("not found", { status: 404 });
    if (request.method === "GET") {
      return yield* HttpServerResponse.json(
        key ? ((yield* read.getQueue(key)) ?? null) : yield* read.listQueues(),
      );
    }
    if (area !== "queues" || !key) return HttpServerResponse.text("not found", { status: 404 });
    if (request.method === "DELETE") {
      yield* clients.write.deleteQueue(key);
      return yield* HttpServerResponse.json({ deleted: key });
    }
    return yield* HttpServerResponse.json(
      yield* clients.write.createQueue(decodeURIComponent(key)),
    );
  }).pipe(
    Effect.catch((error: { _tag: string; message?: string }) =>
      HttpServerResponse.json({ _tag: error._tag, message: error.message }, { status: 500 }),
    ),
  );
