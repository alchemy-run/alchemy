import type * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Redacted from "effect/Redacted";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/**
 * Routes over `WriteScripts`, shared by the fixtures. A script's module is the
 * one text `source`, uploaded as `worker.js`.
 *
 * - `GET /:ns?tags=<filter>`: `listScripts`.
 * - `POST /:ns/:name` with `{ source, tags? }`: `putScript`.
 * - `GET /:ns/:name`: `getScript` (`null` when missing).
 * - `DELETE /:ns/:name`: `deleteScript`.
 * - `GET /:ns/:name/content`: `getScriptContent` (`null` when missing).
 * - `GET /:ns/:name/settings`: `getScriptSettings` (`null` when missing).
 * - `POST /:ns/:name/put-as/:to`: the content of `:name`, put again as `:to`.
 * - `GET /:ns/:name/secrets`, `POST|DELETE /:ns/:name/secrets/:secret`.
 * - `GET /:ns/:name/tags`, `POST /:ns/:name/tags` with `{ tags }`, `DELETE /:ns/:name/tags/:tag`.
 *
 * A failure answers 500 with its `_tag` and `message`.
 */
export const accountRoutes = (scripts: Cloudflare.WorkersForPlatforms.WriteScriptsClient) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest;
    const url = new URL(request.url, "http://placeholder");
    const [, ns, name, area, sub] = url.pathname.split("/").map(decodeURIComponent);
    if (!ns) return HttpServerResponse.text("not found", { status: 404 });
    const json = (value: unknown) => HttpServerResponse.json(value ?? null);
    if (!name) {
      return yield* json(
        yield* scripts.listScripts(ns, { tags: url.searchParams.get("tags") ?? undefined }),
      );
    }
    if (!area) {
      if (request.method === "GET") return yield* json(yield* scripts.getScript(ns, name));
      if (request.method === "DELETE") {
        yield* scripts.deleteScript(ns, name);
        return yield* json({ deleted: name });
      }
      const body = (yield* request.json) as { source: string; tags?: string[] };
      return yield* json(
        yield* scripts.putScript(ns, name, {
          metadata: { compatibilityDate: "2025-01-01", tags: body.tags },
          mainModule: "worker.js",
          modules: [
            {
              name: "worker.js",
              type: "application/javascript+module",
              bytes: encoder.encode(body.source).buffer as ArrayBuffer,
            },
          ],
        }),
      );
    }
    if (area === "content") {
      const content = yield* scripts.getScriptContent(ns, name);
      return yield* json(
        content && {
          etag: content.etag,
          mainModule: content.mainModule,
          modules: content.modules.map((module) => ({
            name: module.name,
            type: module.type,
            text: decoder.decode(module.bytes),
          })),
        },
      );
    }
    if (area === "settings") return yield* json(yield* scripts.getScriptSettings(ns, name));
    if (area === "put-as" && sub) {
      const content = yield* scripts.getScriptContent(ns, name);
      if (!content) return yield* json(null);
      const second = yield* scripts.putScript(ns, sub, {
        metadata: { compatibilityDate: "2025-01-01" },
        mainModule: content.mainModule,
        modules: content.modules,
      });
      const reread = yield* scripts.getScriptContent(ns, sub);
      return yield* json({ etag: content.etag, secondEtag: reread?.etag, second });
    }
    if (area === "secrets") {
      if (!sub) return yield* json(yield* scripts.listScriptSecrets(ns, name));
      if (request.method === "DELETE") {
        yield* scripts.deleteScriptSecret(ns, name, sub);
        return yield* json({ deleted: sub });
      }
      const body = (yield* request.json) as { text: string };
      yield* scripts.putScriptSecret(ns, name, { name: sub, text: Redacted.make(body.text) });
      return yield* json({ put: sub });
    }
    if (area === "tags") {
      if (!sub && request.method === "GET")
        return yield* json(yield* scripts.listScriptTags(ns, name));
      if (!sub) {
        const body = (yield* request.json) as { tags: string[] };
        return yield* json(yield* scripts.putScriptTags(ns, name, body.tags));
      }
      if (request.method === "DELETE") {
        yield* scripts.deleteScriptTag(ns, name, sub);
        return yield* json({ deleted: sub });
      }
    }
    return HttpServerResponse.text("not found", { status: 404 });
  }).pipe(
    Effect.catch((error: { _tag: string; message?: string }) =>
      HttpServerResponse.json({ _tag: error._tag, message: error.message }, { status: 500 }),
    ),
  );
