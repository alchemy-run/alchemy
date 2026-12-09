import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import { accountRoutes } from "./account-routes.ts";

/** `ReadSecretsStore` on a token the deploy mints, granted `Secrets Store Read` only. */
export default class SecretsStoreReadWorker extends Cloudflare.Worker<SecretsStoreReadWorker>()(
  "SecretsStoreReadWorker",
  { main: import.meta.filename, workersDev: true },
  Effect.gen(function* () {
    return { fetch: accountRoutes(yield* Cloudflare.SecretsStore.ReadSecretsStore()) };
  }).pipe(Effect.provide(Cloudflare.SecretsStore.ReadSecretsStoreHttp)),
) {}
