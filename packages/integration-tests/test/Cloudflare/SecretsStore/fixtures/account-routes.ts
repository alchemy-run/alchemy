import type * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Redacted from "effect/Redacted";

/**
 * Routes over the account-level Secrets Store bindings. Every route takes
 * `?store=<storeId>`:
 *
 * - `GET /stores`: `listStores`.
 * - `GET /secrets?search=` and `GET /secrets/:id`: `listSecrets`, `getSecret`
 *   (`null` when missing).
 * - `POST /secrets/:name?value=`: `createSecret`, scoped to Workers.
 * - `PATCH /secrets/:id?comment=`: `updateSecret`.
 * - `DELETE /secrets/:id`: `deleteSecret`.
 *
 * A failure answers 500 with its `_tag` and `message`.
 */
export const accountRoutes = (
  read: Cloudflare.SecretsStore.ReadSecretsStoreClient,
  write?: Cloudflare.SecretsStore.WriteSecretsStoreClient,
) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest;
    const url = new URL(request.url, "http://worker");
    const [, area, key] = url.pathname.split("/");
    const storeId = url.searchParams.get("store") ?? "";
    if (area === "stores") return yield* HttpServerResponse.json(yield* read.listStores());
    if (area !== "secrets") return HttpServerResponse.text("not found", { status: 404 });
    if (request.method === "GET") {
      return yield* HttpServerResponse.json(
        key
          ? ((yield* read.getSecret(storeId, key)) ?? null)
          : yield* read.listSecrets(storeId, {
              search: url.searchParams.get("search") ?? undefined,
            }),
      );
    }
    if (!write || !key) return HttpServerResponse.text("not found", { status: 404 });
    if (request.method === "DELETE") {
      yield* write.deleteSecret(storeId, key);
      return yield* HttpServerResponse.json({ deleted: key });
    }
    if (request.method === "PATCH") {
      return yield* HttpServerResponse.json(
        yield* write.updateSecret(storeId, key, {
          comment: url.searchParams.get("comment") ?? undefined,
        }),
      );
    }
    return yield* HttpServerResponse.json(
      yield* write.createSecret(storeId, key, Redacted.make(url.searchParams.get("value") ?? ""), {
        scopes: ["workers"],
      }),
    );
  }).pipe(
    Effect.catch((error: { _tag: string; message?: string }) =>
      HttpServerResponse.json({ _tag: error._tag, message: error.message }, { status: 500 }),
    ),
  );
