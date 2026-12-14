import * as wfp from "@distilled.cloud/cloudflare/workers-for-platforms";
import { Self } from "alchemy/Self";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import { AccountApiToken } from "../ApiToken/AccountApiToken.ts";
import { CloudflareEnvironment } from "../CloudflareEnvironment.ts";
import { authorizeWith, retrySecretRead } from "../HttpClientUtils.ts";
import { ReadSecret } from "../SecretsStore/ReadSecret.ts";
import { ReadSecretBinding } from "../SecretsStore/ReadSecretBinding.ts";
import { parseScriptContent, toScriptInfo } from "./internal/Scripts.ts";
import { WriteScripts, type ScriptsTokenOptions } from "./WriteScripts.ts";

/**
 * Implementation over the Cloudflare API, usable from any Worker. The host
 * gets one account API token granted `Workers Scripts Write`, unless the
 * binding passes `token`, a Secrets Store secret holding one; then it reads
 * that secret and the deploy creates no token.
 *
 * @layer
 * @provides Cloudflare.WorkersForPlatforms.WriteScripts
 * @product Workers for Platforms
 * @category Workers & Compute
 */
export const WriteScriptsHttp = Layer.effect(
  WriteScripts,
  Effect.gen(function* () {
    const Token = yield* AccountApiToken;
    const readSecret = yield* ReadSecret;
    const self = yield* Self;

    const resolveAuth = Effect.fn(function* (options?: ScriptsTokenOptions) {
      if (options?.token) {
        const secret = options.token;
        const value = yield* readSecret(secret);
        return {
          authorize: authorizeWith({ value: retrySecretRead(value.get()) }),
          accountId: yield* secret.accountId,
        };
      }
      const token = yield* Token(`${self.LogicalId}Token`);
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        const { accountId } = yield* CloudflareEnvironment.current;
        // Cloudflare's narrower "Workers Namespace Editor" role reaches one
        // dispatch namespace, but an `alchemy login` (OAuth) session can't mint
        // it (measured 2026-12-07: 400, "Token creation request was rejected").
        // So the account is the scope, and each call takes its namespace. A
        // caller holding a namespace-scoped token passes it through `token`.
        yield* token.bind`WorkersForPlatforms(Workers Scripts Write)`({
          policies: [
            {
              effect: "allow",
              permissionGroups: ["Workers Scripts Write"],
              resources: { [`com.cloudflare.api.account.${accountId}`]: "*" },
            },
          ],
        });
      }
      return {
        authorize: authorizeWith({ value: yield* token.value }),
        accountId: yield* token.accountId,
      };
    });

    return Effect.fn(function* (options) {
      const { authorize, accountId } = yield* resolveAuth(options);
      const target = (dispatchNamespace: string, scriptName: string) =>
        Effect.map(accountId, (id) => ({ accountId: id, dispatchNamespace, scriptName }));

      const listTags = (namespace: string, name: string) =>
        Effect.gen(function* () {
          const listed = yield* wfp.listDispatchNamespaceScriptTags({
            ...(yield* target(namespace, name)),
          });
          return [...listed.result];
        });

      return {
        putScript: (namespace, name, script) =>
          authorize(
            Effect.gen(function* () {
              const put = yield* wfp.updateDispatchNamespaceScript({
                ...(yield* target(namespace, name)),
                metadata: { ...script.metadata, mainModule: script.mainModule },
                files: script.modules.map(
                  (module) => new File([module.bytes], module.name, { type: module.type }),
                ),
              });
              return toScriptInfo(name, put);
            }),
          ),
        getScript: (namespace, name) =>
          authorize(
            Effect.gen(function* () {
              const got = yield* wfp.getDispatchNamespaceScript(yield* target(namespace, name));
              // For a name the namespace doesn't hold, Cloudflare answers 200 with
              // the namespace's own timestamps and no `script` (measured).
              if (!got.script) return undefined;
              return toScriptInfo(name, got.script);
            }).pipe(
              Effect.catchTag("DispatchNamespaceScriptNotFound", () => Effect.succeed(undefined)),
            ),
          ),
        listScripts: (namespace, options) =>
          authorize(
            Effect.gen(function* () {
              const scripts = yield* Stream.runCollect(
                wfp.listDispatchNamespaceScripts.items({
                  accountId: yield* accountId,
                  dispatchNamespace: namespace,
                  tags: options?.tags,
                }),
              );
              return Array.from(scripts).map((script) => toScriptInfo(script.id ?? "", script));
            }),
          ),
        deleteScript: (namespace, name, options) =>
          authorize(
            Effect.gen(function* () {
              yield* wfp.deleteDispatchNamespaceScript({
                ...(yield* target(namespace, name)),
                force: options?.force,
              });
            }).pipe(Effect.catchTag("DispatchNamespaceScriptNotFound", () => Effect.void)),
          ),
        getScriptContent: (namespace, name) =>
          authorize(
            Effect.gen(function* () {
              const response = yield* wfp.getDispatchNamespaceScriptContent(
                yield* target(namespace, name),
              );
              const chunks = Array.from(yield* Stream.runCollect(response.body));
              return yield* parseScriptContent({
                namespace,
                name,
                contentType: response.contentType,
                etag: response.etag,
                entrypoint: response.cfEntrypoint,
                body: new Blob(chunks as BlobPart[]),
              });
            }).pipe(
              Effect.catchTag("DispatchNamespaceScriptNotFound", () => Effect.succeed(undefined)),
            ),
          ),
        getScriptSettings: (namespace, name) =>
          authorize(
            Effect.gen(function* () {
              return yield* wfp.getDispatchNamespaceScriptSettings(yield* target(namespace, name));
            }).pipe(
              Effect.catchTag("DispatchNamespaceScriptNotFound", () => Effect.succeed(undefined)),
            ),
          ),
        listScriptSecrets: (namespace, name) =>
          authorize(
            Effect.gen(function* () {
              const listed = yield* wfp.listDispatchNamespaceScriptSecrets(
                yield* target(namespace, name),
              );
              return listed.result.map(({ name, type }) => ({ name, type }));
            }),
          ),
        putScriptSecret: (namespace, name, secret) =>
          authorize(
            Effect.gen(function* () {
              yield* wfp.updateDispatchNamespaceScriptSecret({
                ...(yield* target(namespace, name)),
                name: secret.name,
                text: Redacted.make(secret.text),
                type: "secret_text",
              });
            }),
          ),
        deleteScriptSecret: (namespace, name, secretName) =>
          authorize(
            Effect.gen(function* () {
              yield* wfp.deleteDispatchNamespaceScriptSecret({
                ...(yield* target(namespace, name)),
                secretName,
              });
            }).pipe(
              Effect.catchTags({
                DispatchNamespaceScriptNotFound: () => Effect.void,
                SecretNotFound: () => Effect.void,
              }),
            ),
          ),
        listScriptTags: (namespace, name) => authorize(listTags(namespace, name)),
        putScriptTags: (namespace, name, tags) =>
          authorize(
            Effect.gen(function* () {
              const put = yield* wfp.updateDispatchNamespaceScriptTag({
                ...(yield* target(namespace, name)),
                body: tags,
              });
              return [...put.result];
            }),
          ),
        deleteScriptTag: (namespace, name, tag) =>
          authorize(
            Effect.gen(function* () {
              yield* wfp.deleteDispatchNamespaceScriptTag({
                ...(yield* target(namespace, name)),
                tag,
              });
            }),
          ),
      };
    });
  }),
).pipe(Layer.provide(ReadSecretBinding));
