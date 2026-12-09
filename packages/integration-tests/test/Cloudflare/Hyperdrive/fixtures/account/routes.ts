import type * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Redacted from "effect/Redacted";

/**
 * Routes over the account-level Hyperdrive bindings:
 *
 * - `GET /configs` and `GET /configs/:id`: `listConfigs`, `getConfig`
 *   (`null` when missing).
 * - `POST /configs/:name` with a JSON origin (`scheme`, `host`, `port`,
 *   `database`, `user`, `password`): `createConfig`.
 * - `DELETE /configs/:id`: `deleteConfig`.
 *
 * A failure answers 500 with its `_tag` and `message`.
 */
export const hyperdriveRoutes = (
  read: Cloudflare.Hyperdrive.ReadHyperdriveClient,
  write?: Cloudflare.Hyperdrive.WriteHyperdriveClient,
) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest;
    const url = new URL(request.url, "http://worker");
    const [, area, key] = url.pathname.split("/");
    if (area !== "configs") return HttpServerResponse.text("not found", { status: 404 });
    if (request.method === "GET") {
      return yield* HttpServerResponse.json(
        key ? ((yield* read.getConfig(key)) ?? null) : yield* read.listConfigs(),
      );
    }
    if (!write || !key) return HttpServerResponse.text("not found", { status: 404 });
    if (request.method === "DELETE") {
      yield* write.deleteConfig(key);
      return yield* HttpServerResponse.json({ deleted: key });
    }
    const origin = (yield* request.json) as {
      scheme: "postgres";
      host: string;
      port?: number;
      database: string;
      user: string;
      password: string;
    };
    return yield* HttpServerResponse.json(
      yield* write.createConfig(key, { ...origin, password: Redacted.make(origin.password) }),
    );
  }).pipe(
    Effect.catch((error: { _tag: string; message?: string }) =>
      HttpServerResponse.json({ _tag: error._tag, message: error.message }, { status: 500 }),
    ),
  );
