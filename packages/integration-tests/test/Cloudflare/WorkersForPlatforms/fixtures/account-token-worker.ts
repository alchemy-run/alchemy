import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import { accountRoutes } from "./account-routes.ts";

/**
 * The account's Secrets Store. Cloudflare allows one per account, so the
 * resource adopts it, and destroying it is a no-op.
 */
export const OperatorStore = Cloudflare.SecretsStore.Store("WfpAccountOperatorStore");

/**
 * The name the operator's token is kept under in {@link OperatorStore}, per
 * stage. Derived from the stack's stage, which is the same at deploy and in the
 * deployed Worker, so both name the same secret.
 */
export const operatorTokenSecretName = Effect.map(
  Alchemy.Stage,
  (stage) => `WFP_WRITE_TOKEN_${stage.replace(/[^A-Za-z0-9]/g, "_")}`,
);

/**
 * A Worker whose `WriteScripts` calls the Cloudflare API with the operator's
 * token from the Secrets Store, found with `Secret.lookup` the way a platform
 * finds one made outside its stack, so the deploy creates no token for it.
 * Routes: see {@link accountRoutes}.
 */
export default class WfpAccountTokenWorker extends Cloudflare.Worker<WfpAccountTokenWorker>()(
  "WfpAccountTokenWorker",
  { main: import.meta.filename, workersDev: true },
  Effect.gen(function* () {
    const store = yield* OperatorStore;
    const token = Cloudflare.SecretsStore.Secret.lookup({
      storeId: store.storeId,
      name: yield* operatorTokenSecretName,
    });
    return {
      fetch: accountRoutes(yield* Cloudflare.WorkersForPlatforms.WriteScripts({ token })),
    };
  }).pipe(Effect.provide(Cloudflare.WorkersForPlatforms.WriteScriptsHttp)),
) {}
