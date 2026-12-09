import type * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

/**
 * Routes over the account-level Workers Scripts bindings:
 *
 * - `GET /scripts` and `GET /scripts/:name`: `listScripts`, `getScript`
 *   (`null` when missing).
 * - `PUT /scripts/:name?module=`: `putScript`, a one-module Worker whose source
 *   is `module`.
 * - `DELETE /scripts/:name`: `deleteScript`.
 *
 * A failure answers 500 with its `_tag` and `message`.
 */
export const scriptRoutes = (
  read: Cloudflare.Workers.ReadScriptsClient,
  write?: Cloudflare.Workers.WriteScriptsClient,
) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest;
    const url = new URL(request.url, "http://worker");
    const [, area, name] = url.pathname.split("/");
    if (area !== "scripts") return HttpServerResponse.text("not found", { status: 404 });
    if (request.method === "GET") {
      return yield* HttpServerResponse.json(
        name ? ((yield* read.getScript(name)) ?? null) : yield* read.listScripts(),
      );
    }
    if (!write || !name) return HttpServerResponse.text("not found", { status: 404 });
    if (request.method === "DELETE") {
      yield* write.deleteScript(name);
      return yield* HttpServerResponse.json({ deleted: name });
    }
    return yield* HttpServerResponse.json(
      yield* write.putScript(name, {
        mainModule: "index.js",
        modules: { "index.js": url.searchParams.get("module") ?? "" },
        compatibilityDate: "2025-01-01",
      }),
    );
  }).pipe(
    Effect.catch((error: { _tag: string; message?: string }) =>
      HttpServerResponse.json({ _tag: error._tag, message: error.message }, { status: 500 }),
    ),
  );
