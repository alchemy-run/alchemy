import * as d1 from "@distilled.cloud/cloudflare/d1";
import { Self } from "alchemy/Self";
import { StackContext } from "alchemy/StackContext";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { AccountApiToken } from "../ApiToken/AccountApiToken.ts";
import { CloudflareEnvironment } from "../CloudflareEnvironment.ts";
import { authorizeWith, retrySecretRead } from "../HttpClientUtils.ts";
import { scopedPrefix } from "../internal/ScopedName.ts";
import { ReadSecret } from "../SecretsStore/ReadSecret.ts";
import { ReadSecretBinding } from "../SecretsStore/ReadSecretBinding.ts";
import type { Secret } from "../SecretsStore/Secret.ts";
import { cloneDatabase } from "./CloneDatabase.ts";
import {
  ManageDatabases,
  type ManagedDatabase,
  type ManageDatabasesClient,
  type ManageDatabasesOptions,
} from "./ManageDatabases.ts";

/** A database's name is short and DNS-like; the prefix leaves at least 32 characters for a name. */
const MAX_PREFIX_LENGTH = 32;

/**
 * Implementation over the Cloudflare API, usable from any Worker. Each host
 * gets one account API token, granted `D1 Read` and `D1 Write`, unless a
 * binding passes `token`, a Secrets Store secret holding one; then it reads
 * that secret and the deploy creates no token.
 *
 * @layer
 * @provides Cloudflare.D1.ManageDatabases
 * @product D1
 * @category Storage
 */
export const ManageDatabasesHttp = Layer.effect(
  ManageDatabases,
  Effect.gen(function* () {
    const Token = yield* AccountApiToken;
    const readSecret = yield* ReadSecret;
    const self = yield* Self;
    // The stack and stage name each database; the same at deploy and in the Worker.
    const stack = yield* StackContext;

    /** A token the deploy creates for this Worker, as an `AccountApiToken`. */
    const minted = Effect.fn(function* (scope: string) {
      const token = yield* Token(`${self.LogicalId}Token`);
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        const { accountId } = yield* CloudflareEnvironment.current;
        // One grant per service: two bindings with the same scope share the Worker's token.
        yield* token.bind`D1.ManageDatabases(${scope})`({
          policies: [
            {
              effect: "allow",
              // No grant reaches a database that doesn't exist yet.
              permissionGroups: ["D1 Read", "D1 Write"],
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

    /** A token made outside the stack, read from the Secrets Store on each call. */
    const fromSecret = Effect.fn(function* (secret: Secret) {
      const value = yield* readSecret(secret);
      return {
        authorize: authorizeWith({
          value: retrySecretRead(value.get()),
        }),
        accountId: yield* secret.accountId,
      };
    });

    return Effect.fn(function* (scope: string, options?: ManageDatabasesOptions) {
      const prefix = scopedPrefix(
        { stack: stack.name, scope, stage: stack.stage },
        MAX_PREFIX_LENGTH,
      );
      const { authorize, accountId } = options?.token
        ? yield* fromSecret(options.token)
        : yield* minted(scope);

      const toManaged = (db: {
        uuid: string;
        name?: string | null;
        createdAt?: string | null;
      }): ManagedDatabase => ({
        name: (db.name ?? "").slice(prefix.length),
        databaseName: db.name ?? "",
        id: db.uuid,
        createdOn: db.createdAt ?? "",
      });

      /** The databases whose names contain `filter`, read page by page. */
      const named = (filter: string) =>
        Effect.gen(function* () {
          return Array.from(
            yield* Stream.runCollect(
              d1.listDatabases.items({ accountId: yield* accountId, name: filter }),
            ),
          ).filter(
            // As the D1 `Database` resource reads its list: a database has an id.
            (db): db is typeof db & { uuid: string } => db.uuid != null,
          );
        });

      /** A database in scope by exact name: the API finds by id, so the name is looked up. */
      const find = (name: string) =>
        Effect.map(named(`${prefix}${name}`), (dbs) =>
          dbs.find((db) => db.name === `${prefix}${name}`),
        );

      const client: ManageDatabasesClient = {
        create: (name, options) =>
          authorize(
            Effect.gen(function* () {
              const account = yield* accountId;
              const created = yield* d1.createDatabase({
                accountId: account,
                name: `${prefix}${name}`,
                jurisdiction: options?.jurisdiction,
                primaryLocationHint: options?.primaryLocationHint,
              });
              // A created database has an id, as the D1 `Database` resource takes it.
              const databaseId = created.uuid!;
              if (options?.clone) {
                yield* cloneDatabase({
                  accountId: account,
                  sourceDatabaseId: options.clone.databaseId,
                  targetDatabaseId: databaseId,
                }).pipe(
                  // A half-seeded database must not stay: a retried create
                  // would find it (`DatabaseAlreadyExists`) and run unseeded.
                  // The clone's error is the result; a delete that fails too
                  // is logged, since the database is then left behind.
                  Effect.onError(() =>
                    d1
                      .deleteDatabase({ accountId: account, databaseId })
                      .pipe(
                        Effect.catchCause((cause) =>
                          Effect.logError(
                            `D1.ManageDatabases: the clone into ${prefix}${name} failed and its database (${databaseId}) couldn't be deleted`,
                            cause,
                          ),
                        ),
                      ),
                  ),
                );
              }
              return toManaged({ ...created, uuid: databaseId });
            }),
          ),
        get: (name) => authorize(Effect.map(find(name), (db) => db && toManaged(db))),
        list: () =>
          authorize(
            Effect.map(named(prefix), (dbs) =>
              // The name filter matches anywhere in a name; only the prefix is the scope.
              dbs.filter((db) => db.name?.startsWith(prefix)).map(toManaged),
            ),
          ),
        delete: (name) =>
          authorize(
            Effect.gen(function* () {
              const db = yield* find(name);
              if (db === undefined) return;
              yield* d1.deleteDatabase({ accountId: yield* accountId, databaseId: db.uuid });
            }).pipe(Effect.catchTag("DatabaseNotFound", () => Effect.void)),
          ),
      };
      return client;
    });
  }),
).pipe(Layer.provide(ReadSecretBinding));
