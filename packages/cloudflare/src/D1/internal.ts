import * as d1 from "@distilled.cloud/cloudflare/d1";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import { Self } from "alchemy/Self";
import * as Effect from "effect/Effect";
import type * as HttpClient from "effect/http/HttpClient";
import * as Stream from "effect/Stream";
import { AccountApiToken } from "../ApiToken/AccountApiToken.ts";
import { CloudflareEnvironment } from "../CloudflareEnvironment.ts";
import type { Credentials } from "../Credentials.ts";
import { authorizeWith, retrySecretRead } from "../HttpClientUtils.ts";
import { ReadSecret, type SecretError } from "../SecretsStore/ReadSecret.ts";
import type { Secret } from "../SecretsStore/Secret.ts";
import type { D1Database, D1TokenOptions, ReadD1MetadataClient } from "./ReadD1Metadata.ts";

/**
 * Shared scaffolding for the account-level D1 bindings (`ReadD1Metadata`,
 * `WriteD1`): each grants exactly one D1 permission group on the account.
 *
 * @internal
 */
export interface D1Auth {
  authorize: <A, E>(
    eff: Effect.Effect<A, E, Credentials | HttpClient.HttpClient>,
  ) => Effect.Effect<A, E | SecretError, RuntimeContext>;
  accountId: Effect.Effect<string>;
}

/**
 * Resolve the token a D1 account binding calls the API with: the Secrets
 * Store secret in `options.token`, or else an account API token the deploy
 * creates for the host, granted `permissionGroup` on the account.
 *
 * @internal
 */
export const makeD1Auth = (permissionGroup: "D1 Metadata Read" | "D1 Write") =>
  Effect.gen(function* () {
    const Token = yield* AccountApiToken;
    const readSecret = yield* ReadSecret;
    const self = yield* Self;

    return Effect.fn(function* (options?: D1TokenOptions) {
      if (options?.token) {
        const secret = options.token;
        const value = yield* readSecret(secret);
        return {
          authorize: authorizeWith({ value: retrySecretRead(value.get()) }),
          accountId: yield* secret.accountId,
        } satisfies D1Auth;
      }
      const token = yield* Token(`${self.LogicalId}Token`);
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        const { accountId } = yield* CloudflareEnvironment.current;
        // No grant reaches a database that doesn't exist yet: the account is the only scope.
        yield* token.bind`D1(${permissionGroup})`({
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
      } satisfies D1Auth;
    });
  });

/** @internal */
export const toD1Database = (db: {
  uuid?: string | null;
  name?: string | null;
  createdAt?: string | null;
}): D1Database => ({
  id: db.uuid ?? "",
  name: db.name ?? "",
  createdOn: db.createdAt ?? "",
});

/** @internal */
export const makeReadD1MetadataClient = ({
  authorize,
  accountId,
}: D1Auth): ReadD1MetadataClient => ({
  getDatabase: (databaseId) =>
    authorize(
      Effect.gen(function* () {
        const db = yield* d1.getDatabase({ accountId: yield* accountId, databaseId });
        return toD1Database(db);
      }).pipe(Effect.catchTag("DatabaseNotFound", () => Effect.succeed(undefined))),
    ),
  listDatabases: (options) =>
    authorize(
      Effect.gen(function* () {
        const dbs = yield* Stream.runCollect(
          d1.listDatabases.items({ accountId: yield* accountId, name: options?.name }),
        );
        // As the D1 `Database` resource reads its list: a database has an id.
        return Array.from(dbs)
          .filter((db) => db.uuid != null)
          .map(toD1Database);
      }),
    ),
});
