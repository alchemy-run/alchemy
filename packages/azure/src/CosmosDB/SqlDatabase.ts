import * as cosmos from "@distilled.cloud/azure/cosmos_db";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import type { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import { ensureRegistered, ignoreNotFound, orUndefinedIfNotFound, waitUntilGone } from "../Arm.ts";
import { AzureEnvironment } from "../Environment.ts";
import { replaceOnMove } from "../internal/Diff.ts";
import type { Providers } from "../Providers.ts";
import { GroupedResource } from "../StackResourceGroup.ts";
import {
  createOptions,
  hasDedicatedThroughput,
  isOwnedChild,
  syncThroughput,
  type ThroughputProps,
  waitForChild,
  whileAccountBusy,
} from "./Shared.ts";

export interface SqlDatabaseProps extends ThroughputProps {
  /**
   * Resource group of the account. Changing it replaces the database.
   * @default the stack's resource group (`Azure.resourceGroup(...)`, else `<stack>-<stage>`)
   */
  resourceGroup: string;
  /**
   * Name of the Cosmos DB account (kind `GlobalDocumentDB`), e.g.
   * `account.accountName`. Changing it replaces the database.
   */
  account: string;
  /**
   * Database name (up to 255 characters, no `/`, `\`, `#`, or `?`). If
   * omitted, a unique name is generated from the app, stage, and logical
   * ID. Changing it replaces the database.
   */
  name?: string;
}

export interface SqlDatabase extends Resource<
  "Azure.CosmosDB.SqlDatabase",
  SqlDatabaseProps,
  {
    /** Name of the database. */
    databaseName: string;
    /** Name of the Cosmos DB account. */
    account: string;
    /** Resource group of the account. */
    resourceGroup: string;
    /** ARM resource ID of the database. */
    databaseId: string;
    /** System-generated resource ID (`_rid`). */
    rid: string | undefined;
    /** Shared manual throughput in RU/s, when provisioned. */
    throughput: number | undefined;
    /** Shared autoscale maximum throughput in RU/s, when provisioned. */
    autoscaleMaxThroughput: number | undefined;
  },
  never,
  Providers
> {}

/**
 * A database in an Azure Cosmos DB for NoSQL account
 * (`Microsoft.DocumentDB/databaseAccounts/sqlDatabases`). Containers live
 * inside a database; give the database throughput to share it across its
 * containers.
 *
 * Cosmos DB does not keep tags on databases; Alchemy treats one it created
 * (or one under a generated name) as its own.
 *
 * :::caution[Changing `name`, `account`, or `resourceGroup`, or adding or removing throughput, replaces the database]
 * Alchemy creates a new, empty database and deletes the old one with every
 * container and document in it. Changing the throughput value, or
 * switching between `throughput` and `autoscaleMaxThroughput`, applies in
 * place.
 * :::
 *
 * @see https://learn.microsoft.com/azure/cosmos-db/nosql/
 *
 * ### Creating a Database
 * **Example:** Database on a serverless account
 * ```typescript
 * const account = yield* Azure.CosmosDB.DatabaseAccount("db", {
 *   location: "centralus",
 *   capacityMode: "Serverless",
 * });
 * const database = yield* Azure.CosmosDB.SqlDatabase("app", {
 *   account: account.accountName,
 * });
 * ```
 *
 * **Example:** Database with a fixed name
 * ```typescript
 * const database = yield* Azure.CosmosDB.SqlDatabase("app", {
 *   account: account.accountName,
 *   name: "shop",
 * });
 * ```
 *
 * ### Shared Throughput
 * On a provisioned account, throughput on the database is shared by every
 * container that has none of its own. Serverless accounts reject it.
 *
 * **Example:** Manual throughput shared by every container
 * ```typescript
 * const database = yield* Azure.CosmosDB.SqlDatabase("app", {
 *   account: account.accountName,
 *   throughput: 400,
 * });
 * ```
 *
 * **Example:** Autoscale throughput shared by every container
 * ```typescript
 * const database = yield* Azure.CosmosDB.SqlDatabase("app", {
 *   account: account.accountName,
 *   autoscaleMaxThroughput: 1000,
 * });
 * ```
 *
 * ### Adding Containers
 * **Example:** Two containers in one database
 * ```typescript
 * const orders = yield* Azure.CosmosDB.SqlContainer("orders", {
 *   account: account.accountName,
 *   database: database.databaseName,
 *   partitionKey: { paths: ["/customerId"] },
 * });
 * const leases = yield* Azure.CosmosDB.SqlContainer("leases", {
 *   account: account.accountName,
 *   database: database.databaseName,
 *   partitionKey: { paths: ["/id"] },
 * });
 * ```
 *
 * ### Binding to a runtime
 * Bind the containers in the database (`Azure.CosmosDB.SqlContainerRead`,
 * `SqlContainerWrite`, `SqlContainerReadWrite`); each binding assigns a
 * Cosmos DB data role on that one container.
 *
 * **Example:** Query a container from an Azure Function
 * ```typescript
 * // init
 * const orders = yield* Azure.CosmosDB.SqlContainerRead(ordersContainer);
 *
 * // runtime
 * const page = yield* orders.query({
 *   query: "SELECT * FROM c WHERE c.customerId = @id",
 *   parameters: [{ name: "@id", value: "c-1" }],
 *   partitionKey: ["c-1"],
 * });
 * // …provided with Effect.provide(Azure.CosmosDB.SqlContainerReadHttp)
 * ```
 *
 * ### Deleting a Database
 * Destroying the database deletes every container and document in it.
 *
 * **Example:** Keep the database when the stack is destroyed
 * ```typescript
 * import * as RemovalPolicy from "alchemy/RemovalPolicy";
 *
 * const database = yield* Azure.CosmosDB.SqlDatabase("app", {
 *   account: account.accountName,
 * }).pipe(RemovalPolicy.retain());
 * ```
 *
 * @resource
 */
export const SqlDatabase = GroupedResource<SqlDatabase>("Azure.CosmosDB.SqlDatabase");

const createDatabaseName = (id: string) => createPhysicalName({ id, maxLength: 255 });

const getDatabase = (
  subscriptionId: string,
  resourceGroupName: string,
  accountName: string,
  databaseName: string,
) =>
  orUndefinedIfNotFound(
    cosmos.GetSqlResourceSqlDatabase({
      subscriptionId,
      resourceGroupName,
      accountName,
      databaseName,
    }),
  );

const toAttrs = (
  resourceGroup: string,
  account: string,
  name: string,
  database: cosmos.GetSqlResourceSqlDatabaseResponse,
  throughput: ThroughputProps,
): SqlDatabase["Attributes"] => ({
  databaseName: name,
  account,
  resourceGroup,
  databaseId: database.id ?? "",
  rid: database.properties?.resource?._rid,
  throughput: throughput.throughput,
  autoscaleMaxThroughput: throughput.autoscaleMaxThroughput,
});

export const SqlDatabaseProvider = () =>
  Provider.succeed(SqlDatabase, {
    stables: ["databaseName", "account", "resourceGroup", "databaseId", "rid"],

    // Databases disappear with their account.
    list: Effect.fn(function* () {
      return [];
    }),

    diff: Effect.fn(function* ({ news, output }) {
      if (output === undefined) return undefined;
      if (!isResolved(news)) return replaceOnMove(news, output, ["resourceGroup"]);
      if (
        news.resourceGroup.toLowerCase() !== output.resourceGroup.toLowerCase() ||
        news.account !== output.account ||
        (news.name !== undefined && news.name !== output.databaseName) ||
        hasDedicatedThroughput(news) !== hasDedicatedThroughput(output)
      ) {
        return { action: "replace" } as const;
      }
      return undefined;
    }),

    read: Effect.fn(function* ({ id, olds, output }) {
      const { subscriptionId } = yield* AzureEnvironment.current;
      const resourceGroup = output?.resourceGroup ?? olds?.resourceGroup;
      const account = output?.account ?? olds?.account;
      if (resourceGroup === undefined || account === undefined) {
        return undefined;
      }
      const name = output?.databaseName ?? olds?.name ?? (yield* createDatabaseName(id));
      const observed = yield* getDatabase(subscriptionId, resourceGroup, account, name);
      if (observed === undefined) return undefined;
      const attrs = toAttrs(resourceGroup, account, name, observed, {
        throughput: output?.throughput,
        autoscaleMaxThroughput: output?.autoscaleMaxThroughput,
      });
      return isOwnedChild(output, olds?.name) ? attrs : Unowned(attrs);
    }),

    reconcile: Effect.fn(function* ({ id, news, output }) {
      const { subscriptionId } = yield* AzureEnvironment.current;
      yield* ensureRegistered(subscriptionId, "Microsoft.DocumentDB");
      const { resourceGroup, account } = news;
      const name = news.name ?? output?.databaseName ?? (yield* createDatabaseName(id));
      const where = {
        subscriptionId,
        resourceGroupName: resourceGroup,
        accountName: account,
        databaseName: name,
      };
      const label = `Cosmos DB SQL database ${name}`;
      const get = getDatabase(subscriptionId, resourceGroup, account, name);

      // Observe.
      let observed = yield* get;

      // Ensure. Nothing else is mutable in place except throughput, which
      // `options` sets only at creation.
      if (observed === undefined) {
        yield* cosmos
          .SqlResourcesCreateUpdateSqlDatabase({
            ...where,
            properties: {
              resource: { id: name },
              options: createOptions(news),
            },
          })
          .pipe(Effect.retry(whileAccountBusy));
        observed = yield* waitForChild(label, get, () => true);
      }

      // Sync dedicated throughput against observed throughput settings.
      const throughput = yield* syncThroughput(label, news, {
        get: cosmos.GetSqlResourceSqlDatabaseThroughput(where),
        update: (resource) =>
          cosmos.UpdateSqlResourceSqlDatabaseThroughput({
            ...where,
            properties: { resource },
          }),
        toAutoscale: cosmos.MigrateSqlResourceSqlDatabaseToAutoscale(where),
        toManual: cosmos.MigrateSqlResourceSqlDatabaseToManualThroughput(where),
      });

      return toAttrs(resourceGroup, account, name, observed, throughput);
    }),

    delete: Effect.fn(function* ({ output }) {
      const { subscriptionId } = yield* AzureEnvironment.current;
      yield* ignoreNotFound(
        cosmos
          .DeleteSqlResourceSqlDatabase({
            subscriptionId,
            resourceGroupName: output.resourceGroup,
            accountName: output.account,
            databaseName: output.databaseName,
          })
          .pipe(Effect.retry(whileAccountBusy)),
      );
      yield* waitUntilGone(
        `Cosmos DB SQL database ${output.databaseName}`,
        getDatabase(subscriptionId, output.resourceGroup, output.account, output.databaseName),
        { interval: "3 seconds", times: 60 },
      );
    }),

    nuke: {
      dependsOn: ["Azure.CosmosDB.DatabaseAccount", "Azure.Resources.ResourceGroup"],
    },
  });
