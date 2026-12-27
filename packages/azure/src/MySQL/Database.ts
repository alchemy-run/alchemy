import {
  diffMigrations,
  MigrationError,
  migrationsAttrs,
  migrationsInputOf,
  runMigrations,
  stampedOf,
  withMySqlExecutor,
  type MigrationAttributes,
  type MigrationsInput,
} from "@alchemy.run/sql/Migrations";
import * as mysql from "@distilled.cloud/azure/mysql";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import type { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import {
  ensureRegistered,
  ignoreNotFound,
  orUndefinedIfNotFound,
  waitForProvisioned,
  waitUntilGone,
} from "../Arm.ts";
import { AzureEnvironment } from "../Environment.ts";
import { replaceOnMove } from "../internal/Diff.ts";
import type { Providers } from "../Providers.ts";
import { GroupedResource } from "../StackResourceGroup.ts";
import {
  getServer,
  MYSQL_NAMESPACE,
  serverOwnedByStack,
  type ServerRef,
  whileServerBusy,
} from "./common.ts";

export interface DatabaseProps {
  /**
   * Resource group of the server.
   *
   * :::caution
   * Changing it replaces the database and deletes its data.
   * :::
   * @default the stack's resource group (`Azure.resourceGroup(...)`, else `<stack>-<stage>`)
   */
  resourceGroup: string;
  /**
   * Name of the `Azure.MySQL.FlexibleServer` that holds the database.
   *
   * :::caution
   * Changing it replaces the database and deletes its data.
   * :::
   */
  server: string;
  /**
   * Database name (up to 64 characters). The built-in `mysql`, `sys`,
   * `information_schema`, and `performance_schema` databases cannot be
   * managed.
   *
   * :::caution
   * Changing it replaces the database and deletes its data.
   * :::
   * @default a unique name generated from the app, stage, and logical ID
   */
  name?: string;
  /**
   * Character set.
   *
   * :::caution
   * Changing it replaces the database and deletes its data.
   * :::
   * @default "utf8mb4"
   */
  charset?: string;
  /**
   * Collation, e.g. `utf8mb4_unicode_ci`.
   *
   * :::caution
   * Changing it replaces the database and deletes its data.
   * :::
   * @default the character set's default collation on the server (`utf8mb4_0900_ai_ci` on MySQL 8)
   */
  collation?: string;
  /**
   * SQL migrations to apply on deploy, once the database exists. Accepts a
   * directory, `{ dir, table?, drizzleTable? }`, or a `Drizzle.Schema`'s
   * output (`drizzleSchema` does not apply to MySQL). Only pending
   * migrations run; editing or removing an applied file fails the deploy
   * with `RewrittenMigrationHistoryError`. Bookkeeping lives in Alchemy's
   * `__alchemy_migrations` table.
   *
   * Migrations connect from the deploying machine to the server's public
   * endpoint over TLS, so the server must allow public access and a
   * firewall rule must admit the deploying machine's address.
   */
  migrations?: MigrationsInput;
  /**
   * MySQL login that `migrations` run as. It owns the tables the
   * migrations create. Usually the server's `administratorLogin`.
   */
  migrationsUser?: string;
  /**
   * Password of `migrationsUser`. Usually the server's
   * `administratorLoginPassword`.
   */
  migrationsPassword?: Redacted.Redacted<string>;
}

export interface Database extends Resource<
  "Azure.MySQL.Database",
  DatabaseProps,
  {
    /** Name of the database. */
    databaseName: string;
    /** ARM resource ID of the database. */
    databaseId: string;
    /** Name of the flexible server. */
    server: string;
    /** Resource group of the server. */
    resourceGroup: string;
    /** Character set. */
    charset: string;
    /** Collation. */
    collation: string;
  } & MigrationAttributes,
  never,
  Providers
> {}

/**
 * A database on an Azure Database for MySQL flexible server
 * (`Microsoft.DBforMySQL/flexibleServers/databases`).
 *
 * Databases cannot be tagged. Alchemy treats a database as its own when its
 * server carries this stack and stage's ownership tags.
 *
 * :::caution[Changing `name`, `server`, `charset`, `collation`, or `resourceGroup` replaces the database]
 * Alchemy creates a new, empty database and drops the old one with its
 * data.
 * :::
 *
 * See [Create and manage databases in Azure Database for MySQL](https://learn.microsoft.com/azure/mysql/flexible-server/overview).
 *
 * ### Creating a Database
 * **Example:** Database with the default charset and collation
 * ```typescript
 * const server = yield* Azure.MySQL.FlexibleServer("MySql", {
 *   location: "centralus",
 * });
 * const db = yield* Azure.MySQL.Database("App", {
 *   server: server.serverName,
 *   name: "app",
 * });
 * ```
 *
 * **Example:** Custom collation
 * ```typescript
 * const reports = yield* Azure.MySQL.Database("Reports", {
 *   server: server.serverName,
 *   charset: "utf8mb4",
 *   collation: "utf8mb4_unicode_ci",
 * });
 * ```
 *
 * ### Migrations
 * **Example:** Apply a directory of migrations as the server admin
 * ```typescript
 * const server = yield* Azure.MySQL.FlexibleServer("MySql", {
 *   administratorLogin: "app_admin",
 * });
 * const deployer = yield* Azure.MySQL.FirewallRule("Deployer", {
 *   server: server.serverName,
 *   startIpAddress: "203.0.113.7",
 *   endIpAddress: "203.0.113.7",
 * });
 * const db = yield* Azure.MySQL.Database("App", {
 *   // Through the rule, so migrations run once it admits the deployer.
 *   server: deployer.server,
 *   migrations: "./migrations",
 *   migrationsUser: server.administratorLogin,
 *   migrationsPassword: server.administratorLoginPassword,
 * });
 * ```
 *
 * Each deploy runs only the files that haven't run yet and records them in
 * `__alchemy_migrations`. MySQL commits DDL statements as it runs them, so
 * a failed file can leave its earlier statements applied. Migrations
 * connect from the deploying machine, so a firewall rule must admit its
 * address.
 *
 * ### Binding to a runtime
 * The runtime connects with a MySQL driver. Yield the host name and
 * database name inside the host to put them in its app settings, then read
 * them at runtime.
 *
 * **Example:** Read the connection values inside an Azure Function
 * ```typescript
 * // init
 * const host = yield* server.fullyQualifiedDomainName;
 * const databaseName = yield* db.databaseName;
 *
 * // runtime
 * const hostName = yield* host;
 * const name = yield* databaseName;
 * ```
 *
 * @resource
 */
export const Database = GroupedResource<Database>("Azure.MySQL.Database");

export class ReservedDatabaseName extends Data.TaggedError("Azure.MySQL.ReservedDatabaseName")<{
  readonly databaseName: string;
  readonly message: string;
}> {}

const RESERVED = new Set(["mysql", "sys", "information_schema", "performance_schema"]);
const DEFAULT_CHARSET = "utf8mb4";

const createDatabaseName = Effect.fn(function* (id: string) {
  const name = yield* createPhysicalName({
    id,
    maxLength: 64,
    lowercase: true,
    delimiter: "_",
  });
  return name.replace(/[^a-z0-9_]/g, "_");
});

interface DatabaseRef extends ServerRef {
  readonly databaseName: string;
}

const getDatabase = (ref: DatabaseRef) => orUndefinedIfNotFound(mysql.GetDatabase(ref));

const toAttrs = (
  ref: DatabaseRef,
  database: mysql.GetDatabaseResponse,
  migrations?: Partial<MigrationAttributes>,
): Database["Attributes"] => ({
  migrationsDir: migrations?.migrationsDir,
  migrationsTable: migrations?.migrationsTable,
  migrationsHashes: migrations?.migrationsHashes ?? {},
  databaseName: ref.databaseName,
  databaseId: database.id ?? "",
  server: ref.serverName,
  resourceGroup: ref.resourceGroupName,
  charset: database.properties?.charset ?? DEFAULT_CHARSET,
  collation: database.properties?.collation ?? "",
});

const sameText = (a: string | undefined, b: string | undefined) =>
  a?.toLowerCase() === b?.toLowerCase();

/**
 * A `mysql2` connection to the database through the server's public
 * endpoint, as `user`, for the scope of `use`.
 */
const withDatabaseExecutor = Effect.fn(function* <A, E, R>(
  ref: DatabaseRef,
  user: string | undefined,
  password: Redacted.Redacted<string> | undefined,
  use: Parameters<typeof withMySqlExecutor<A, E, R>>[1],
) {
  if (user === undefined || password === undefined) {
    return yield* new MigrationError({
      message: `Migrations on MySQL database '${ref.databaseName}' need migrationsUser and migrationsPassword`,
    });
  }
  const server = yield* getServer(ref).pipe(
    Effect.mapError(
      (cause) => new MigrationError({ message: `Reading MySQL server '${ref.serverName}'`, cause }),
    ),
  );
  const host = server?.properties?.fullyQualifiedDomainName;
  if (host === undefined) {
    return yield* new MigrationError({
      message: `MySQL server '${ref.serverName}' has no public host name to connect to`,
    });
  }
  return yield* withMySqlExecutor(
    {
      host,
      port: 3306,
      database: ref.databaseName,
      user,
      password: Redacted.value(password),
      // Azure requires TLS and presents a publicly trusted certificate.
      ssl: { rejectUnauthorized: true },
    },
    use,
  );
});

export const DatabaseProvider = () =>
  Provider.succeed(Database, {
    stables: ["databaseName", "databaseId", "server", "resourceGroup"],

    // Databases live inside a server; nuke removes them with it.
    list: Effect.fn(function* () {
      return [];
    }),

    diff: Effect.fn(function* ({ news, output }) {
      if (output === undefined) return undefined;
      if (!isResolved(news)) return replaceOnMove(news, output, ["resourceGroup"]);
      if (
        !sameText(news.resourceGroup, output.resourceGroup) ||
        !sameText(news.server, output.server) ||
        (news.name !== undefined && news.name !== output.databaseName) ||
        !sameText(news.charset ?? DEFAULT_CHARSET, output.charset) ||
        (news.collation !== undefined && !sameText(news.collation, output.collation))
      ) {
        return { action: "replace" } as const;
      }
      if (yield* diffMigrations({ news, output })) {
        return { action: "update" } as const;
      }
      return undefined;
    }),

    read: Effect.fn(function* ({ id, olds, output }) {
      const { subscriptionId } = yield* AzureEnvironment.current;
      const resourceGroupName = output?.resourceGroup ?? olds?.resourceGroup;
      const serverName = output?.server ?? olds?.server;
      if (resourceGroupName === undefined || serverName === undefined) {
        return undefined;
      }
      const ref: DatabaseRef = {
        subscriptionId,
        resourceGroupName,
        serverName,
        databaseName: output?.databaseName ?? olds?.name ?? (yield* createDatabaseName(id)),
      };
      const observed = yield* getDatabase(ref);
      if (observed === undefined) return undefined;
      const attrs = toAttrs(ref, observed, output);
      return (yield* serverOwnedByStack(ref)) ? attrs : Unowned(attrs);
    }),

    reconcile: Effect.fn(function* ({ id, news, output }) {
      const { subscriptionId } = yield* AzureEnvironment.current;
      yield* ensureRegistered(subscriptionId, MYSQL_NAMESPACE);
      const databaseName = news.name ?? output?.databaseName ?? (yield* createDatabaseName(id));
      if (RESERVED.has(databaseName)) {
        return yield* new ReservedDatabaseName({
          databaseName,
          message: `'${databaseName}' is a built-in database and cannot be managed`,
        });
      }
      const ref: DatabaseRef = {
        subscriptionId,
        resourceGroupName: news.resourceGroup,
        serverName: news.server,
        databaseName,
      };

      // Observe; databases are existence-only (no update API).
      const observed = yield* getDatabase(ref);

      // Ensure. The PUT is a long-running operation (202 + empty body).
      if (observed === undefined) {
        yield* mysql
          .DatabasesCreateOrUpdate({
            ...ref,
            properties: {
              charset: news.charset ?? DEFAULT_CHARSET,
              collation: news.collation,
            },
          })
          .pipe(Effect.retry(whileServerBusy));
      }
      const fresh = yield* waitForProvisioned(
        `MySQL database ${databaseName}`,
        getDatabase(ref),
        () => undefined,
        { interval: "5 seconds", times: 60 },
      );

      // Sync migrations last, once the database is ready; the shared
      // pipeline skips the ones that already ran.
      const migrationsInput = migrationsInputOf(news);
      const run = migrationsInput
        ? yield* runMigrations({
            input: migrationsInput,
            stamped: stampedOf(output),
            withExecutor: (apply) =>
              withDatabaseExecutor(ref, news.migrationsUser, news.migrationsPassword, apply),
          })
        : undefined;
      return {
        ...toAttrs(ref, fresh),
        ...migrationsAttrs({ input: migrationsInput, run, output }),
      };
    }),

    delete: Effect.fn(function* ({ output }) {
      const { subscriptionId } = yield* AzureEnvironment.current;
      const ref: DatabaseRef = {
        subscriptionId,
        resourceGroupName: output.resourceGroup,
        serverName: output.server,
        databaseName: output.databaseName,
      };
      yield* ignoreNotFound(mysql.DeleteDatabase(ref).pipe(Effect.retry(whileServerBusy)));
      yield* waitUntilGone(`MySQL database ${output.databaseName}`, getDatabase(ref), {
        interval: "5 seconds",
        times: 60,
      });
    }),

    nuke: { dependsOn: ["Azure.MySQL.FlexibleServer"] },
  });
