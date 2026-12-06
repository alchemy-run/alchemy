import type * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

/**
 * Routes over the custom-hostname bindings, shared by the fixtures. A
 * hostname is found with `listCustomHostnames({ hostname })`, then addressed
 * by its id:
 *
 * - `POST /hostnames/:hostname`: `WriteCustomHostnames.createCustomHostname`.
 * - `DELETE /hostnames/:hostname`: `deleteCustomHostname`, by the found id.
 * - `GET /hostnames/:hostname`: the found hostname (`null` when missing).
 * - `GET /hostnames`: `listCustomHostnames`.
 * - `GET /ids/:id`: `getCustomHostname` (`null` when missing).
 * - `GET /read/:hostname` and `GET /read`: the same reads through
 *   `ReadCustomHostnames`.
 *
 * A failure answers 500 with its `_tag` and `message`.
 */
export const hostnameRoutes = (clients: {
  write: Cloudflare.CustomHostname.WriteCustomHostnamesClient;
  read?: Cloudflare.CustomHostname.ReadCustomHostnamesClient;
}) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest;
    const url = new URL(request.url, "http://placeholder");
    const [, area, key] = url.pathname.split("/");
    const reader = area === "read" ? clients.read : clients.write;
    if (!reader) return HttpServerResponse.text("not found", { status: 404 });
    const find = (hostname: string) =>
      Effect.map(reader.listCustomHostnames({ hostname }), ([found]) => found);
    if (area === "ids" && key) {
      return yield* HttpServerResponse.json((yield* reader.getCustomHostname(key)) ?? null);
    }
    if (area !== "hostnames" && area !== "read") {
      return HttpServerResponse.text("not found", { status: 404 });
    }
    if (request.method === "GET") {
      return yield* HttpServerResponse.json(
        key ? ((yield* find(key)) ?? null) : yield* reader.listCustomHostnames(),
      );
    }
    if (area !== "hostnames" || !key) return HttpServerResponse.text("not found", { status: 404 });
    if (request.method === "DELETE") {
      const found = yield* find(key);
      if (found) yield* clients.write.deleteCustomHostname(found.customHostnameId);
      return yield* HttpServerResponse.json({ deleted: key });
    }
    return yield* HttpServerResponse.json(yield* clients.write.createCustomHostname(key));
  }).pipe(
    Effect.catch((error: { _tag: string; message?: string }) =>
      HttpServerResponse.json({ _tag: error._tag, message: error.message }, { status: 500 }),
    ),
  );
