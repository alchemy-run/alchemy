import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";

/**
 * The account's Secrets Store. Cloudflare allows one per account, so the
 * resource adopts it, and destroying it is a no-op.
 */
export const OperatorStore = Cloudflare.SecretsStore.Store("ManageDatabasesOperatorStore");

/**
 * The name the operator's token is kept under in {@link OperatorStore}, per
 * stage. Derived from the stack's stage, which is the same at deploy and in the
 * deployed Worker, so both name the same secret.
 */
export const operatorTokenSecretName = Effect.map(
  Alchemy.Stage,
  (stage) => `D1_DATABASES_TOKEN_${stage.replace(/[^A-Za-z0-9]/g, "_")}`,
);

/**
 * A Worker whose `ManageDatabases` calls the Cloudflare API with the operator's
 * token from the Secrets Store, found with `Secret.lookup` the way a platform
 * finds one made outside its stack, so the deploy creates no token for it.
 *
 * - `POST /databases/:name`: `create`.
 * - `GET /databases/:name`: `get` (`null` when missing).
 * - `DELETE /databases/:name`: `delete`.
 * - `GET /metadata?name=<filter>`: `ReadD1Metadata.listDatabases`.
 * - `GET /metadata/:id`: `ReadD1Metadata.getDatabase` (`null` when missing).
 *
 * A failure answers 500 with its `_tag` and `message`.
 */
export default class ManageDatabasesTokenWorker extends Cloudflare.Worker<ManageDatabasesTokenWorker>()(
  "ManageDatabasesTokenWorker",
  { main: import.meta.filename, workersDev: true },
  Effect.gen(function* () {
    const store = yield* OperatorStore;
    const token = Cloudflare.SecretsStore.Secret.lookup({
      storeId: store.storeId,
      name: yield* operatorTokenSecretName,
    });
    const client = yield* Cloudflare.D1.ManageDatabases("t", { token });
    // No `token`: the deploy mints this Worker one, granted `D1 Metadata Read` only.
    const metadata = yield* Cloudflare.D1.ReadD1Metadata();

    const route = Effect.gen(function* () {
      const request = yield* HttpServerRequest;
      const url = new URL(request.url, "http://placeholder");
      const [, area, name] = url.pathname.split("/");
      if (area === "metadata")
        return yield* HttpServerResponse.json(
          name
            ? ((yield* metadata.getDatabase(name)) ?? null)
            : yield* metadata.listDatabases({ name: url.searchParams.get("name") ?? undefined }),
        );
      if (area !== "databases" || !name)
        return HttpServerResponse.text("not found", { status: 404 });
      if (request.method === "POST")
        return yield* HttpServerResponse.json(yield* client.create(name));
      if (request.method === "DELETE") {
        yield* client.delete(name);
        return yield* HttpServerResponse.json({ deleted: name });
      }
      return yield* HttpServerResponse.json((yield* client.get(name)) ?? null);
    });

    return {
      fetch: route.pipe(
        Effect.catch((error: { _tag: string; message?: string }) =>
          HttpServerResponse.json({ _tag: error._tag, message: error.message }, { status: 500 }),
        ),
      ),
    };
  }).pipe(
    Effect.provide(Layer.mergeAll(Cloudflare.D1.WriteD1Http, Cloudflare.D1.ReadD1MetadataHttp)),
  ),
) {}
