import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { accountRoutes } from "./account-routes.ts";

/**
 * The account's Secrets Store. Cloudflare allows one per account, so the
 * resource adopts it, and destroying it is a no-op.
 */
export const OperatorStore = Cloudflare.SecretsStore.Store("QueuesAccountOperatorStore");

/**
 * The name the operator's token is kept under in {@link OperatorStore}, per
 * stage. Derived from the stack's stage, which is the same at deploy and in the
 * deployed Worker, so both name the same secret.
 */
export const operatorTokenSecretName = Effect.map(
  Alchemy.Stage,
  (stage) => `QUEUES_WRITE_TOKEN_${stage.replace(/[^A-Za-z0-9]/g, "_")}`,
);

/**
 * A Worker whose `WriteQueues` calls the Cloudflare API with the operator's
 * token from the Secrets Store, found with `Secret.lookup` the way a platform
 * finds one made outside its stack, and whose `ReadQueuesMetadata` has no `token`,
 * so the deploy mints it one granted `Queues Metadata Read` only. Routes: see
 * {@link accountRoutes}.
 */
export default class QueuesAccountTokenWorker extends Cloudflare.Worker<QueuesAccountTokenWorker>()(
  "QueuesAccountTokenWorker",
  { main: import.meta.filename, workersDev: true },
  Effect.gen(function* () {
    const store = yield* OperatorStore;
    const token = Cloudflare.SecretsStore.Secret.lookup({
      storeId: store.storeId,
      name: yield* operatorTokenSecretName,
    });
    const write = yield* Cloudflare.Queues.WriteQueues({ token });
    const metadata = yield* Cloudflare.Queues.ReadQueuesMetadata();
    return { fetch: accountRoutes({ write, metadata }) };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(Cloudflare.Queues.WriteQueuesHttp, Cloudflare.Queues.ReadQueuesMetadataHttp),
    ),
  ),
) {}
