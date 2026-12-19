import * as kv from "@distilled.cloud/cloudflare/kv";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import { Self } from "alchemy/Self";
import * as Effect from "effect/Effect";
import type * as HttpClient from "effect/http/HttpClient";
import * as Stream from "effect/Stream";
import { AccountApiToken } from "../../ApiToken/AccountApiToken.ts";
import { CloudflareEnvironment } from "../../CloudflareEnvironment.ts";
import type { Credentials } from "../../Credentials.ts";
import { authorizeWith, retrySecretRead } from "../../HttpClientUtils.ts";
import { ReadSecret, type SecretError } from "../../SecretsStore/ReadSecret.ts";
import type {
  KVNamespaceInfo,
  KVStorageTokenOptions,
  ReadStorageMetadataClient,
} from "../ReadStorageMetadata.ts";

/**
 * Shared scaffolding for the account-level KV bindings (`ReadStorageMetadata`,
 * `WriteStorage`): each grants exactly one KV permission group on the account.
 *
 * @internal
 */
export interface KVStorageAuth {
  authorize: <A, E>(
    eff: Effect.Effect<A, E, Credentials | HttpClient.HttpClient>,
  ) => Effect.Effect<A, E | SecretError, RuntimeContext>;
  accountId: Effect.Effect<string>;
}

/**
 * Resolve the token a KV account binding calls the API with: the Secrets
 * Store secret in `options.token`, or else an account API token the deploy
 * creates for the host, granted `permissionGroup` on the account.
 *
 * @internal
 */
export const makeKVStorageAuth = (
  permissionGroup: "Workers KV Storage Metadata Read" | "Workers KV Storage Write",
) =>
  Effect.gen(function* () {
    const Token = yield* AccountApiToken;
    const readSecret = yield* ReadSecret;
    const self = yield* Self;

    return Effect.fn(function* (options?: KVStorageTokenOptions) {
      if (options?.token) {
        const secret = options.token;
        const value = yield* readSecret(secret);
        return {
          authorize: authorizeWith({ value: retrySecretRead(value.get()) }),
          accountId: yield* secret.accountId,
        } satisfies KVStorageAuth;
      }
      const token = yield* Token(`${self.LogicalId}Token`);
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        const { accountId } = yield* CloudflareEnvironment.current;
        // No grant reaches a namespace that doesn't exist yet: the account is the only scope.
        yield* token.bind`KV(${permissionGroup})`({
          policies: [
            {
              effect: "allow",
              permissionGroups: [permissionGroup],
              resources: { [`com.cloudflare.api.account.${accountId}`]: "*" },
            },
          ],
        });
      }
      return {
        authorize: authorizeWith({ value: yield* token.value }),
        accountId: yield* token.accountId,
      } satisfies KVStorageAuth;
    });
  });

/** @internal */
export const toKVNamespaceInfo = (ns: { id: string; title: string }): KVNamespaceInfo => ({
  id: ns.id,
  title: ns.title,
});

/** @internal */
export const makeReadStorageMetadataClient = ({
  authorize,
  accountId,
}: KVStorageAuth): ReadStorageMetadataClient => ({
  getNamespace: (namespaceId) =>
    authorize(
      Effect.gen(function* () {
        return toKVNamespaceInfo(
          yield* kv.getNamespace({ accountId: yield* accountId, namespaceId }),
        );
      }).pipe(Effect.catchTag("NamespaceNotFound", () => Effect.succeed(undefined))),
    ),
  listNamespaces: () =>
    authorize(
      Effect.gen(function* () {
        const all = yield* Stream.runCollect(
          kv.listNamespaces.items({ accountId: yield* accountId, perPage: 1000 }),
        );
        return Array.from(all).map(toKVNamespaceInfo);
      }),
    ),
});
