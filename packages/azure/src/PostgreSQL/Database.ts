import {
  diffMigrations,
  MigrationError,
  migrationsAttrs,
  migrationsInputOf,
  runMigrations,
  stampedOf,
  withPgExecutor,
  type MigrationAttributes,
  type MigrationsInput,
} from "@alchemy.run/sql/Migrations";
import * as postgresql from "@distilled.cloud/azure/postgresql";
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
  POSTGRES_NAMESPACE,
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
   * Name of the `Azure.PostgreSQL.FlexibleServer` that holds the database.
   *
   * :::caution
   * Changing it replaces the database and deletes its data.
   * :::
   */
  server: string;
  /**
   * Database name (case-sensitive, up to 63 characters). The built-in
   * `postgres`, `azure_maintenance`, and `azure_sys` databases cannot be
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
   * @default "UTF8"
   */
  charset?: string;
  /**
   * Collation, e.g. `en_US.utf8` or `C`.
   *
   * :::caution
   * Changing it replaces the database and deletes its data.
   * :::
   * @default "en_US.utf8"
   */
  collation?: string;
  /**
   * SQL migrations to apply on deploy, once the database exists. Accepts a
   * directory, `{ dir, table?, drizzleSchema?, drizzleTable? }`, or a `Drizzle.Schema`'s output. Only
   * pending migrations run; editing or removing an applied file fails the
   * deploy with `RewrittenMigrationHistoryError`. Bookkeeping lives in
   * Alchemy's `__alchemy_migrations` table.
   *
   * Migrations connect from the deploying machine to the server's public
   * endpoint over TLS, so the server must allow public access and a
   * firewall rule must admit the deploying machine's address.
   */
  migrations?: MigrationsInput;
  /**
   * PostgreSQL login that `migrations` run as. It owns the tables the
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
  "Azure.PostgreSQL.Database",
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
 * A database on an Azure Database for PostgreSQL flexible server
 * (`Microsoft.DBforPostgreSQL/flexibleServers/databases`).
 *
 * Databases cannot be tagged. Alchemy treats a database as its own when its
 * server carries this stack and stage's ownership tags.
 *
 * :::caution[Changing `name`, `server`, `charset`, `collation`, or `resourceGroup` replaces the database]
 * Alchemy creates a new, empty database and drops the old one with its
 * data.
 * :::
 *
 * See [Create a database in Azure Database for PostgreSQL](https://learn.microsoft.com/azure/postgresql/flexible-server/quickstart-create-server).
 *
 * ### Creating a Database
 * **Example:** Database with the default charset and collation
 * ```typescript
 * const server = yield* Azure.PostgreSQL.FlexibleServer("Postgres", {
 *   location: "centralus",
 * });
 * const db = yield* Azure.PostgreSQL.Database("App", {
 *   server: server.serverName,
 *   name: "app",
 * });
 * // db.databaseName === "app"
 * ```
 *
 * **Example:** Custom collation
 * ```typescript
 * const reports = yield* Azure.PostgreSQL.Database("Reports", {
 *   server: server.serverName,
 *   collation: "C",
 * });
 * ```
 *
 * ### Migrations
 * **Example:** Apply a directory of migrations as the server admin
 * ```typescript
 * const server = yield* Azure.PostgreSQL.FlexibleServer("Postgres", {
 *   administratorLogin: "app_admin",
 * });
 * const deployer = yield* Azure.PostgreSQL.FirewallRule("Deployer", {
 *   server: server.serverName,
 *   startIpAddress: "203.0.113.7",
 *   endIpAddress: "203.0.113.7",
 * });
 * const db = yield* Azure.PostgreSQL.Database("App", {
 *   // Through the rule, so migrations run once it admits the deployer.
 *   server: deployer.server,
 *   migrations: "./migrations",
 *   migrationsUser: server.administratorLogin,
 *   migrationsPassword: server.administratorLoginPassword,
 * });
 * ```
 *
 * Each deploy runs only the files that haven't run yet, inside a
 * transaction per file, and records them in `__alchemy_migrations`.
 * Migrations connect from the deploying machine, so a firewall rule must
 * admit its address.
 *
 * ### Binding to a runtime
 * The runtime connects with a PostgreSQL driver. Yield the host name and
 * database name inside the host to put them in its app settings, then read
 * them at runtime (see `Azure.PostgreSQL.FlexibleServer` for the whole
 * Function).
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
 * // `postgresql://<user>:<password>@${hostName}:5432/${name}?sslmode=require`
 * ```
 *
 * @resource
 */
export const Database = GroupedResource<Database>("Azure.PostgreSQL.Database");

export class ReservedDatabaseName extends Data.TaggedError(
  "Azure.PostgreSQL.ReservedDatabaseName",
)<{ readonly databaseName: string; readonly message: string }> {}

const RESERVED = new Set(["postgres", "azure_maintenance", "azure_sys"]);
const DEFAULT_CHARSET = "UTF8";
const DEFAULT_COLLATION = "en_US.utf8";

const createDatabaseName = Effect.fn(function* (id: string) {
  const name = yield* createPhysicalName({
    id,
    maxLength: 63,
    lowercase: true,
    delimiter: "_",
  });
  return name.replace(/[^a-z0-9_]/g, "_");
});

interface DatabaseRef extends ServerRef {
  readonly databaseName: string;
}

const getDatabase = (ref: DatabaseRef) => orUndefinedIfNotFound(postgresql.GetDatabase(ref));

const toAttrs = (
  ref: DatabaseRef,
  database: postgresql.GetDatabaseResponse,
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
  collation: database.properties?.collation ?? DEFAULT_COLLATION,
});

const sameText = (a: string | undefined, b: string | undefined) =>
  a?.toLowerCase() === b?.toLowerCase();

/**
 * A `pg` connection to the database through the server's public endpoint,
 * as `user`, for the scope of `use`.
 */
const withDatabaseExecutor = Effect.fn(function* <A, E, R>(
  ref: DatabaseRef,
  user: string | undefined,
  password: Redacted.Redacted<string> | undefined,
  use: Parameters<typeof withPgExecutor<A, E, R>>[1],
) {
  if (user === undefined || password === undefined) {
    return yield* new MigrationError({
      message: `Migrations on PostgreSQL database '${ref.databaseName}' need migrationsUser and migrationsPassword`,
    });
  }
  const server = yield* getServer(ref).pipe(
    Effect.mapError(
      (cause) =>
        new MigrationError({ message: `Reading PostgreSQL server '${ref.serverName}'`, cause }),
    ),
  );
  const host = server?.properties?.fullyQualifiedDomainName;
  if (host === undefined) {
    return yield* new MigrationError({
      message: `PostgreSQL server '${ref.serverName}' has no public host name to connect to`,
    });
  }
  return yield* withPgExecutor(
    {
      host,
      port: 5432,
      database: ref.databaseName,
      user,
      password: Redacted.value(password),
      // Azure requires TLS and presents a publicly trusted certificate.
      ssl: { rejectUnauthorized: true, servername: host },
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
        !sameText(news.collation ?? DEFAULT_COLLATION, output.collation)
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
      yield* ensureRegistered(subscriptionId, POSTGRES_NAMESPACE);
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
        yield* postgresql
          .CreateDatabase({
            ...ref,
            properties: {
              charset: news.charset ?? DEFAULT_CHARSET,
              collation: news.collation ?? DEFAULT_COLLATION,
            },
          })
          .pipe(Effect.retry(whileServerBusy));
      }
      const fresh = yield* waitForProvisioned(
        `PostgreSQL database ${databaseName}`,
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
      yield* ignoreNotFound(postgresql.DeleteDatabase(ref).pipe(Effect.retry(whileServerBusy)));
      yield* waitUntilGone(`PostgreSQL database ${output.databaseName}`, getDatabase(ref), {
        interval: "5 seconds",
        times: 60,
      });
    }),

    nuke: { dependsOn: ["Azure.PostgreSQL.FlexibleServer"] },
  });
