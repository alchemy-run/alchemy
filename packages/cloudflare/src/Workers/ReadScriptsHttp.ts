import * as workers from "@distilled.cloud/cloudflare/workers";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { makeAccountAuth, type AccountAuth } from "../internal/AccountAuth.ts";
import { ReadSecretBinding } from "../SecretsStore/ReadSecretBinding.ts";
import { ReadScripts, type ReadScriptsClient, type WorkerScriptInfo } from "./ReadScripts.ts";

/** @internal */
export const toWorkerScriptInfo = (script: {
  id?: string | null;
  compatibilityDate?: string | null;
  createdOn?: string | null;
  modifiedOn?: string | null;
}): WorkerScriptInfo => ({
  name: script.id ?? "",
  compatibilityDate: script.compatibilityDate ?? undefined,
  createdOn: script.createdOn ?? "",
  modifiedOn: script.modifiedOn ?? "",
});

/** @internal */
export const makeReadScriptsClient = ({ authorize, accountId }: AccountAuth): ReadScriptsClient => {
  const listScripts = () =>
    authorize(
      Effect.gen(function* () {
        const all = yield* Stream.runCollect(
          workers.listScripts.items({ accountId: yield* accountId }),
        );
        return Array.from(all, toWorkerScriptInfo);
      }),
    );
  return {
    listScripts,
    // The Workers API reads one script only as its code, so its details come
    // from the list.
    getScript: (name) =>
      Effect.map(listScripts(), (all) => all.find((script) => script.name === name)),
  };
};

/**
 * Implementation over the Cloudflare API, usable from any Worker. The host
 * gets one account API token granted `Workers Scripts Read`, unless the
 * binding passes `token`, a Secrets Store secret holding one; then it reads
 * that secret and the deploy creates no token.
 *
 * @layer
 * @provides Cloudflare.Workers.ReadScripts
 * @product Workers
 * @category Workers & Compute
 */
export const ReadScriptsHttp = Layer.effect(
  ReadScripts,
  Effect.gen(function* () {
    const auth = yield* makeAccountAuth("Workers", "Workers Scripts Read");
    return Effect.fn(function* (options) {
      return makeReadScriptsClient(yield* auth(options));
    });
  }),
).pipe(Layer.provide(ReadSecretBinding));
