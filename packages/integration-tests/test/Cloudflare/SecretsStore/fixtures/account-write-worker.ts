import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import { accountRoutes } from "./account-routes.ts";

/** `WriteSecretsStore` on a token the deploy mints, granted `Secrets Store Write` only. */
export default class SecretsStoreWriteWorker extends Cloudflare.Worker<SecretsStoreWriteWorker>()(
  "SecretsStoreWriteWorker",
  { main: import.meta.filename, workersDev: true },
  Effect.gen(function* () {
    const write = yield* Cloudflare.SecretsStore.WriteSecretsStore();
    return { fetch: accountRoutes(write, write) };
  }).pipe(Effect.provide(Cloudflare.SecretsStore.WriteSecretsStoreHttp)),
) {}
