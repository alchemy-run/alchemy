import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { hostnameRoutes } from "./hostname-routes.ts";
import { zoneName } from "./hostname-worker.ts";

/**
 * The account's Secrets Store. Cloudflare allows one per account, so the
 * resource adopts it, and destroying it is a no-op.
 */
export const OperatorStore = Cloudflare.SecretsStore.Store("HostnameOperatorStore");

/**
 * The name the operator's token is kept under in {@link OperatorStore}, per
 * stage. Derived from the stack's stage, which is the same at deploy and in the
 * deployed Worker, so both name the same secret.
 */
export const operatorTokenSecretName = Effect.map(
  Alchemy.Stage,
  (stage) => `HOSTNAME_WRITE_TOKEN_${stage.replace(/[^A-Za-z0-9]/g, "_")}`,
);

/**
 * A Worker whose `WriteCustomHostnames` calls the Cloudflare API with the
 * operator's token from the Secrets Store, found with `Secret.lookup` the way
 * a platform finds one made outside its stack, and whose
 * `ReadCustomHostnames` has no `token`, so the deploy mints it one granted
 * `SSL and Certificates Read` only. Routes: see {@link hostnameRoutes}.
 */
export default class HostnameTokenWorker extends Cloudflare.Worker<HostnameTokenWorker>()(
  "HostnameTokenWorker",
  { main: import.meta.filename, workersDev: true },
  Effect.gen(function* () {
    const zone = Cloudflare.Zone.Zone.lookup({ name: yield* zoneName });
    const store = yield* OperatorStore;
    const token = Cloudflare.SecretsStore.Secret.lookup({
      storeId: store.storeId,
      name: yield* operatorTokenSecretName,
    });
    const write = yield* Cloudflare.CustomHostname.WriteCustomHostnames(zone, { token });
    const read = yield* Cloudflare.CustomHostname.ReadCustomHostnames(zone);
    return { fetch: hostnameRoutes({ write, read }) };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Cloudflare.CustomHostname.WriteCustomHostnamesHttp,
        Cloudflare.CustomHostname.ReadCustomHostnamesHttp,
      ),
    ),
  ),
) {}
