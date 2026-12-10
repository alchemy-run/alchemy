import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { accountRoutes } from "./account-routes.ts";

/**
 * The account's Secrets Store. Cloudflare allows one per account, so the
 * resource adopts it, and destroying it is a no-op.
 */
export const OperatorStore = Cloudflare.SecretsStore.Store("VectorizeAccountOperatorStore");

/**
 * The name the operator's token is kept under in {@link OperatorStore}, per
 * stage. Derived from the stack's stage, which is the same at deploy and in the
 * deployed Worker, so both name the same secret.
 */
export const operatorTokenSecretName = Effect.map(
  Alchemy.Stage,
  (stage) => `VECTORIZE_WRITE_TOKEN_${stage.replace(/[^A-Za-z0-9]/g, "_")}`,
);

/**
 * A Worker whose `WriteVectorize` calls the Cloudflare API with the operator's
 * token from the Secrets Store, found with `Secret.lookup` the way a platform
 * finds one made outside its stack, and whose `ReadVectorize` has no `token`,
 * so the deploy mints it one granted `Vectorize Read` only. Routes: see
 * {@link accountRoutes}.
 */
export default class VectorizeAccountTokenWorker extends Cloudflare.Worker<VectorizeAccountTokenWorker>()(
  "VectorizeAccountTokenWorker",
  { main: import.meta.filename, workersDev: true },
  Effect.gen(function* () {
    const store = yield* OperatorStore;
    const token = Cloudflare.SecretsStore.Secret.lookup({
      storeId: store.storeId,
      name: yield* operatorTokenSecretName,
    });
    const write = yield* Cloudflare.Vectorize.WriteVectorize({ token });
    const read = yield* Cloudflare.Vectorize.ReadVectorize();
    return { fetch: accountRoutes({ write, read }) };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Cloudflare.Vectorize.WriteVectorizeHttp,
        Cloudflare.Vectorize.ReadVectorizeHttp,
      ),
    ),
  ),
) {}
