import * as workers from "@distilled.cloud/cloudflare/workers";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { makeAccountAuth } from "../internal/AccountAuth.ts";
import { ReadSecretBinding } from "../SecretsStore/ReadSecretBinding.ts";
import { makeReadScriptsClient, toWorkerScriptInfo } from "./ReadScriptsHttp.ts";
import { WriteScripts } from "./WriteScripts.ts";

/**
 * Implementation over the Cloudflare API, usable from any Worker. The host
 * gets one account API token granted `Workers Scripts Write`, unless the
 * binding passes `token`, a Secrets Store secret holding one; then it reads
 * that secret and the deploy creates no token.
 *
 * @layer
 * @provides Cloudflare.Workers.WriteScripts
 * @product Workers
 * @category Workers & Compute
 */
export const WriteScriptsHttp = Layer.effect(
  WriteScripts,
  Effect.gen(function* () {
    const makeAuth = yield* makeAccountAuth("Workers", "Workers Scripts Write");
    return Effect.fn(function* (options) {
      const auth = yield* makeAuth(options);
      const { authorize, accountId } = auth;
      return {
        ...makeReadScriptsClient(auth),
        putScript: (name, script) =>
          authorize(
            Effect.gen(function* () {
              const uploaded = yield* workers.putScript({
                accountId: yield* accountId,
                scriptName: name,
                metadata: {
                  mainModule: script.mainModule,
                  compatibilityDate: script.compatibilityDate,
                  compatibilityFlags: script.compatibilityFlags,
                },
                files: Object.entries(script.modules).map(
                  ([file, source]) =>
                    new File([source], file, { type: "application/javascript+module" }),
                ),
              });
              return toWorkerScriptInfo({ ...uploaded, id: uploaded.id ?? name });
            }),
          ),
        deleteScript: (name) =>
          authorize(
            Effect.gen(function* () {
              yield* workers.deleteScript({ accountId: yield* accountId, scriptName: name });
            }).pipe(Effect.catchTag("WorkerNotFound", () => Effect.void)),
          ),
      };
    });
  }),
).pipe(Layer.provide(ReadSecretBinding));
