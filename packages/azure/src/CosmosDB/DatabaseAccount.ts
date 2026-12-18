import * as cosmos from "@distilled.cloud/azure/cosmos_db";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import type { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import {
  collectAll,
  desiredTags,
  ensureRegistered,
  hasAnyAlchemyTag,
  ignoreNotFound,
  isOwned,
  orUndefinedIfNotFound,
  resourceGroupOf,
  tagsDiffer,
  userTags,
  waitForProvisioned,
  waitUntilGone,
} from "../Arm.ts";
import { AzureEnvironment } from "../Environment.ts";
import { replaceOnMove } from "../internal/Diff.ts";
import type { Providers } from "../Providers.ts";
import { GroupedResource } from "../StackResourceGroup.ts";
import { canonical, whileAccountBusy } from "./Shared.ts";

export type DatabaseAccountKind = "GlobalDocumentDB" | "MongoDB";

/**
 * How the account bills for throughput: `Provisioned` (request units per
 * second you reserve on databases or containers) or `Serverless` (billed per
 * request unit consumed, nothing while idle).
 */
export type DatabaseAccountCapacityMode = "Provisioned" | "Serverless";

/**
 * Account capabilities. The API capabilities (`EnableTable`,
 * `EnableCassandra`, `EnableGremlin`, `EnableMongo`) can only be set when
 * the account is created.
 */
export type DatabaseAccountCapability =
  | "EnableTable"
  | "EnableCassandra"
  | "EnableGremlin"
  | "EnableMongo"
  | "EnableMongoRoleBasedAccessControl"
  | "EnableNoSQLVectorSearch"
  | "EnableNoSQLFullTextSearch"
  | (string & {});

export type ConsistencyLevel =
  | "Eventual"
  | "Session"
  | "BoundedStaleness"
  | "Strong"
  | "ConsistentPrefix";

export interface DatabaseAccountConsistencyPolicy {
  /** Default consistency level for reads. */
  defaultConsistencyLevel: ConsistencyLevel;
  /**
   * Number of stale requests tolerated (1 - 2,147,483,647). Required for
   * `BoundedStaleness`.
   */
  maxStalenessPrefix?: number;
  /** Staleness window in seconds (5 - 86400). Required for `BoundedStaleness`. */
  maxIntervalInSeconds?: number;
}

export interface DatabaseAccountLocation {
  /** Azure region, e.g. `eastus`. */
  locationName: string;
  /** Failover priority; `0` is the write region. Must be unique per region. */
  failoverPriority: number;
  /**
   * Spread the region's replicas across availability zones.
   * @default false
   */
  isZoneRedundant?: boolean;
}

export interface DatabaseAccountVirtualNetworkRule {
  /** ARM ID of the subnet allowed to reach the account. */
  id: string;
  /**
   * Create the rule before the subnet has the `Microsoft.AzureCosmosDB`
   * service endpoint enabled.
   */
  ignoreMissingVNetServiceEndpoint?: boolean;
}

export interface DatabaseAccountCorsRule {
  /** Comma-separated origins allowed to call the account. */
  allowedOrigins: string;
  /** Comma-separated HTTP methods. */
  allowedMethods?: string;
  /** Comma-separated request headers. */
  allowedHeaders?: string;
  /** Comma-separated response headers exposed to the browser. */
  exposedHeaders?: string;
  /** Preflight cache duration in seconds. */
  maxAgeInSeconds?: number;
}

export interface DatabaseAccountProps {
  /**
   * Resource group the account is created in. Changing it replaces the account.
   * @default the stack's resource group (`Azure.resourceGroup(...)`, else `<stack>-<stage>`)
   */
  resourceGroup: string;
  /**
   * Globally unique account name: 3-44 lowercase letters, digits, and
   * hyphens, not starting or ending with a hyphen. If omitted, a unique name
   * is generated from the app, stage, and logical ID. Changing it replaces
   * the account.
   */
  name?: string;
  /**
   * Azure location of the account (its resource location). Changing it
   * replaces the account.
   * @default the `Azure.Location` layer, else the profile location, else `eastus`
   */
  location?: string;
  /**
   * API kind. `GlobalDocumentDB` serves the NoSQL, Table, Cassandra, and
   * Gremlin APIs (with the matching capability); `MongoDB` serves the API
   * for MongoDB. Changing it replaces the account.
   * @default "GlobalDocumentDB"
   */
  kind?: DatabaseAccountKind;
  /**
   * How the account bills for throughput. `Serverless` bills per request
   * unit and costs nothing while idle; `Provisioned` bills for the
   * throughput you reserve.
   *
   * :::caution
   * Changing it replaces the account and deletes its data.
   * :::
   * @default "Provisioned"
   */
  capacityMode?: DatabaseAccountCapacityMode;
  /**
   * Account capabilities, e.g. `["EnableTable"]` for the Table API. Adding
   * or removing a create-only capability (`EnableTable`, `EnableCassandra`,
   * `EnableGremlin`, `EnableMongo`) replaces the account; other
   * capabilities are added in place.
   * @default [] (a NoSQL account)
   */
  capabilities?: DatabaseAccountCapability[];
  /**
   * Replication regions. Region changes are applied in place but take
   * several minutes per region.
   * @default a single region at `location` with failover priority 0
   */
  locations?: DatabaseAccountLocation[];
  /**
   * Default consistency policy.
   * @default { defaultConsistencyLevel: "Session" }
   */
  consistencyPolicy?: DatabaseAccountConsistencyPolicy;
  /**
   * Use the Cosmos DB free tier (1000 RU/s and 25 GB free). Only one account
   * per subscription can use it. Changing it replaces the account.
   * @default false
   */
  enableFreeTier?: boolean;
  /**
   * Automatically fail over the write region during a regional outage.
   * @default unmanaged (Azure's default is `false`)
   */
  enableAutomaticFailover?: boolean;
  /**
   * Accept writes in every region (multi-region writes).
   * @default unmanaged (Azure's default is `false`)
   */
  enableMultipleWriteLocations?: boolean;
  /**
   * Whether the public endpoint accepts traffic.
   * @default Azure's default (`Enabled`)
   */
  publicNetworkAccess?: "Enabled" | "Disabled";
  /**
   * IPv4 addresses or CIDR ranges allowed through the firewall.
   * @default unmanaged (Azure's default allows every address)
   */
  ipRules?: string[];
  /**
   * Enforce `virtualNetworkRules`.
   * @default unmanaged (Azure's default is `false`)
   */
  isVirtualNetworkFilterEnabled?: boolean;
  /**
   * Subnets allowed through the firewall.
   * @default unmanaged (none)
   */
  virtualNetworkRules?: DatabaseAccountVirtualNetworkRule[];
  /**
   * Let trusted Azure services bypass the firewall.
   * @default unmanaged (Azure's default is `None`)
   */
  networkAclBypass?: "None" | "AzureServices";
  /**
   * Reject account-key authentication so only Microsoft Entra ID (RBAC via
   * `SqlRoleAssignment`) can access data.
   * @default unmanaged (Azure's default is `false`)
   */
  disableLocalAuth?: boolean;
  /**
   * Reject metadata writes (databases, containers, throughput) made with account keys.
   * @default unmanaged (Azure's default is `false`)
   */
  disableKeyBasedMetadataWriteAccess?: boolean;
  /**
   * Minimum TLS version accepted by the endpoints.
   * @default "Tls12"
   */
  minimalTlsVersion?: "Tls" | "Tls11" | "Tls12";
  /**
   * Upper bound on the total provisioned throughput (RU/s) across the
   * account; `-1` removes the limit. A useful cost guard.
   * @default unmanaged (Azure's default is `-1`, no limit)
   */
  totalThroughputLimit?: number;
  /**
   * MongoDB wire-protocol version, e.g. `"4.2"` or `"7.0"` (kind `MongoDB` only).
   * @default unmanaged (Azure's default for new accounts)
   */
  serverVersion?: string;
  /**
   * Enable the analytical store (Synapse Link). Cannot be disabled once enabled.
   * @default unmanaged (Azure's default is `false`)
   */
  enableAnalyticalStorage?: boolean;
  /**
   * CORS rules for browser access.
   * @default unmanaged (none)
   */
  cors?: DatabaseAccountCorsRule[];
  /**
   * User tags. Alchemy ownership tags (`alchemy::stack`, `alchemy::stage`,
   * `alchemy::id`) are merged in automatically.
   * @default {}
   */
  tags?: Record<string, string>;
}

export interface DatabaseAccount extends Resource<
  "Azure.CosmosDB.DatabaseAccount",
  DatabaseAccountProps,
  {
    /** Name of the account. */
    accountName: string;
    /** ARM resource ID of the account; use it as a role-assignment scope. */
    accountId: string;
    /** Resource group that holds the account. */
    resourceGroup: string;
    /** Location of the account (lowercase, no spaces, e.g. `eastus`). */
    location: string;
    /** API kind. */
    kind: string;
    /** Data-plane endpoint, e.g. `https://{name}.documents.azure.com:443/`. */
    documentEndpoint: string;
    /** How the account bills for throughput. */
    capacityMode: DatabaseAccountCapacityMode;
    /** Enabled capabilities. */
    capabilities: string[];
    /** Write regions. */
    writeLocations: string[];
    /** Read regions. */
    readLocations: string[];
    /** Whether the account uses the free tier. */
    enableFreeTier: boolean;
    /** User tags (Alchemy ownership tags stripped). */
    tags: Record<string, string>;
  },
  never,
  Providers
> {}

/**
 * An Azure Cosmos DB database account (`Microsoft.DocumentDB/databaseAccounts`):
 * the globally distributed endpoint that hosts your NoSQL databases,
 * MongoDB databases, or tables.
 *
 * Alchemy creates a single-region account with `Session` consistency and
 * TLS 1.2 in the stack's resource group. Serverless accounts
 * (`capacityMode: "Serverless"`) bill per request unit and cost
 * nothing while idle. Runtimes reach the data through bindings on its
 * containers, which assign a Cosmos DB data-plane role to the host's Entra
 * identity, so you never handle account keys.
 *
 * :::caution[Changing `name`, `resourceGroup`, `location`, `kind`, `capacityMode`, `enableFreeTier`, or a create-only capability replaces the account]
 * Alchemy creates a new, empty account and deletes the old one with every
 * database in it. The create-only capabilities are `EnableTable`,
 * `EnableCassandra`, `EnableGremlin`, and `EnableMongo`.
 * :::
 *
 * :::caution[Creating or deleting an account takes minutes]
 * A serverless account in `centralus` takes about a minute. In busy
 * regions, creation has taken 25 minutes or more (seen in `eastus`).
 * :::
 *
 * @see https://learn.microsoft.com/azure/cosmos-db/introduction
 *
 * ### Creating an Account
 * **Example:** Serverless NoSQL account
 * ```typescript
 * const account = yield* Azure.CosmosDB.DatabaseAccount("db", {
 *   location: "centralus",
 *   capacityMode: "Serverless",
 * });
 * // account.documentEndpoint → "https://{name}.documents.azure.com:443/"
 * ```
 *
 * **Example:** Provisioned account on the free tier
 * ```typescript
 * const account = yield* Azure.CosmosDB.DatabaseAccount("db", {
 *   enableFreeTier: true,
 * });
 * const database = yield* Azure.CosmosDB.SqlDatabase("app", {
 *   account: account.accountName,
 *   throughput: 1000,
 * });
 * ```
 *
 * **Example:** Cap the account's total throughput
 * ```typescript
 * const account = yield* Azure.CosmosDB.DatabaseAccount("db", {
 *   totalThroughputLimit: 4000,
 * });
 * ```
 *
 * ### Authentication
 * **Example:** Keyless account (Entra ID only)
 * ```typescript
 * const account = yield* Azure.CosmosDB.DatabaseAccount("db", {
 *   capacityMode: "Serverless",
 *   disableLocalAuth: true,
 *   disableKeyBasedMetadataWriteAccess: true,
 * });
 * ```
 *
 * ### Other APIs
 * **Example:** API for MongoDB account
 * ```typescript
 * const mongo = yield* Azure.CosmosDB.DatabaseAccount("mongo", {
 *   kind: "MongoDB",
 *   capacityMode: "Serverless",
 *   capabilities: ["EnableMongo"],
 *   serverVersion: "4.2",
 * });
 * ```
 *
 * **Example:** Table API account
 * ```typescript
 * const tables = yield* Azure.CosmosDB.DatabaseAccount("tables", {
 *   capacityMode: "Serverless",
 *   capabilities: ["EnableTable"],
 * });
 * ```
 *
 * ### Replication
 * **Example:** Two regions with automatic failover
 * ```typescript
 * const account = yield* Azure.CosmosDB.DatabaseAccount("db", {
 *   location: "eastus",
 *   locations: [
 *     { locationName: "eastus", failoverPriority: 0 },
 *     { locationName: "westus", failoverPriority: 1 },
 *   ],
 *   enableAutomaticFailover: true,
 *   consistencyPolicy: { defaultConsistencyLevel: "Session" },
 * });
 * ```
 *
 * **Example:** Multi-region writes with zone redundancy
 * ```typescript
 * const account = yield* Azure.CosmosDB.DatabaseAccount("db", {
 *   location: "westeurope",
 *   locations: [
 *     { locationName: "westeurope", failoverPriority: 0, isZoneRedundant: true },
 *     { locationName: "northeurope", failoverPriority: 1 },
 *   ],
 *   enableMultipleWriteLocations: true,
 * });
 * ```
 *
 * ### Consistency
 * **Example:** Bounded staleness
 * ```typescript
 * const account = yield* Azure.CosmosDB.DatabaseAccount("db", {
 *   consistencyPolicy: {
 *     defaultConsistencyLevel: "BoundedStaleness",
 *     maxStalenessPrefix: 100_000,
 *     maxIntervalInSeconds: 300,
 *   },
 * });
 * ```
 *
 * ### Network Access
 * **Example:** Allow one IP range and trusted Azure services
 * ```typescript
 * const account = yield* Azure.CosmosDB.DatabaseAccount("db", {
 *   ipRules: ["203.0.113.0/24"],
 *   networkAclBypass: "AzureServices",
 * });
 * ```
 *
 * **Example:** Private account behind a private endpoint
 * ```typescript
 * const account = yield* Azure.CosmosDB.DatabaseAccount("db", {
 *   publicNetworkAccess: "Disabled",
 * });
 * const endpoint = yield* Azure.Network.PrivateEndpoint("cosmos", {
 *   subnetId: subnet.subnetId,
 *   privateLinkServiceConnections: [
 *     { privateLinkServiceId: account.accountId, groupIds: ["Sql"] },
 *   ],
 * });
 * ```
 *
 * **Example:** Browser access with CORS
 * ```typescript
 * const account = yield* Azure.CosmosDB.DatabaseAccount("db", {
 *   cors: [{ allowedOrigins: "https://app.example.com", allowedMethods: "GET,POST" }],
 * });
 * ```
 *
 * ### Binding to a runtime
 * Bind the containers in the account: each binding assigns a Cosmos DB
 * data-plane role on that one container to the host's principal (the
 * managed identity on an Azure Function, Web App, Container App, container
 * group, or VM; an Entra service principal on any other host).
 *
 * **Example:** Read and write documents from an Azure Function
 * ```typescript
 * export default class Api extends Azure.Functions.Function<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const todosContainer = yield* Todos;
 *     const todos = yield* Azure.CosmosDB.SqlContainerReadWrite(todosContainer);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const todo = { id: crypto.randomUUID(), owner: "sam", title: "ship", done: false };
 *         const created = yield* todos.create({ document: todo, partitionKey: [todo.owner] });
 *         return yield* HttpServerResponse.json({ etag: created.etag }, { status: 201 });
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Azure.CosmosDB.SqlContainerReadWriteHttp)),
 * ) {}
 * ```
 *
 * **Example:** Manual failover from a runtime
 * ```typescript
 * // init: a custom role with only failoverPriorityChange/action on the account
 * const changeFailoverPriority = yield* Azure.CosmosDB.ChangeFailoverPriority(account);
 *
 * // runtime
 * yield* changeFailoverPriority({
 *   failoverPolicies: [
 *     { locationName: "westus", failoverPriority: 0 },
 *     { locationName: "eastus", failoverPriority: 1 },
 *   ],
 * });
 * // …provided with Effect.provide(Azure.CosmosDB.ChangeFailoverPriorityHttp)
 * ```
 *
 * ### Event Sources
 * **Example:** Consume a container's change feed
 * ```typescript
 * yield* Azure.CosmosDB.consumeChangeFeed(todos, { leases }, (documents) =>
 *   Effect.log(`${documents.length} todos changed`),
 * );
 * // …provided with Effect.provide(Azure.Functions.CosmosDBChangeFeedEventSource)
 * ```
 *
 * ### Deleting an Account
 * Destroying the account deletes every database, container, and document
 * in it, and takes several minutes.
 *
 * **Example:** Keep the account when the stack is destroyed
 * ```typescript
 * import * as RemovalPolicy from "alchemy/RemovalPolicy";
 *
 * const account = yield* Azure.CosmosDB.DatabaseAccount("db", {
 *   capacityMode: "Serverless",
 * }).pipe(RemovalPolicy.retain());
 * ```
 *
 * @resource
 */
export const DatabaseAccount = GroupedResource<DatabaseAccount>("Azure.CosmosDB.DatabaseAccount");

type ObservedAccount = cosmos.GetDatabaseAccountResponse;

/**
 * Wait budget for account operations: 30 minutes. An in-place update of
 * consistency and firewall rules took 18 minutes in centralus, and creates
 * in busy regions take 25 minutes or more.
 */
const ACCOUNT_WAIT = { interval: "10 seconds", times: 180 } as const;

/** Capabilities that can only be set when the account is created. */
const CREATE_ONLY_CAPABILITIES = new Set(
  ["EnableTable", "EnableCassandra", "EnableGremlin", "EnableMongo"].map((c) => c.toLowerCase()),
);

/**
 * The account's capacity mode. Accounts created before `capacityMode`
 * existed report serverless as the `EnableServerless` capability instead.
 */
const capacityModeOf = (
  capacityMode: string | undefined,
  capabilities: readonly string[],
): DatabaseAccountCapacityMode =>
  capacityMode === "Serverless" || capabilities.some((c) => c.toLowerCase() === "enableserverless")
    ? "Serverless"
    : "Provisioned";

const createOnly = (capabilities: readonly string[] | undefined) =>
  [...new Set((capabilities ?? []).map((c) => c.toLowerCase()))]
    .filter((c) => CREATE_ONLY_CAPABILITIES.has(c))
    .sort()
    .join(",");

/** Cosmos reports regions by display name (`East US`); compare as `eastus`. */
const normalizeLocation = (location: string | undefined) =>
  (location ?? "").toLowerCase().replace(/\s+/g, "");

const createAccountName = Effect.fn(function* (id: string) {
  const name = yield* createPhysicalName({
    id,
    maxLength: 44,
    lowercase: true,
  });
  return name
    .replace(/[^a-z0-9-]/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^-+|-+$/g, "");
});

const getAccount = (subscriptionId: string, resourceGroupName: string, accountName: string) =>
  orUndefinedIfNotFound(
    cosmos.GetDatabaseAccount({
      subscriptionId,
      resourceGroupName,
      accountName,
    }),
  );

const toAttrs = (
  resourceGroup: string,
  name: string,
  account: ObservedAccount,
): DatabaseAccount["Attributes"] => {
  const props = account.properties;
  return {
    accountName: name,
    accountId: account.id ?? "",
    resourceGroup,
    location: normalizeLocation(account.location),
    kind: account.kind ?? "GlobalDocumentDB",
    documentEndpoint: props?.documentEndpoint ?? "",
    capacityMode: capacityModeOf(
      props?.capacityMode,
      (props?.capabilities ?? []).flatMap((c) => (c.name ? [c.name] : [])),
    ),
    capabilities: (props?.capabilities ?? []).flatMap((c) => (c.name ? [c.name] : [])),
    writeLocations: (props?.writeLocations ?? []).map((l) => normalizeLocation(l.locationName)),
    readLocations: (props?.readLocations ?? []).map((l) => normalizeLocation(l.locationName)),
    enableFreeTier: props?.enableFreeTier ?? false,
    tags: userTags(account.tags),
  };
};

const desiredLocations = (news: DatabaseAccountProps, location: string): cosmos.LocationInput[] =>
  (news.locations ?? [{ locationName: location, failoverPriority: 0 }]).map((l) => ({
    locationName: normalizeLocation(l.locationName),
    failoverPriority: l.failoverPriority,
    isZoneRedundant: l.isZoneRedundant ?? false,
  }));

const locationKey = (
  locations: ReadonlyArray<{
    locationName?: string;
    failoverPriority?: number;
    isZoneRedundant?: boolean;
  }>,
) =>
  [...locations]
    .map(
      (l) =>
        `${normalizeLocation(l.locationName)}:${l.failoverPriority ?? 0}:${l.isZoneRedundant ?? false}`,
    )
    .sort()
    .join(",");

/**
 * The PATCH body needed to move the observed account to the desired
 * properties; empty when converged. Unset props are left as observed.
 */
const propertyDelta = (
  news: DatabaseAccountProps,
  location: string,
  observed: ObservedAccount,
): cosmos.DatabaseAccountUpdatePropertiesInput => {
  const props: cosmos.DatabaseAccountGetProperties = observed.properties ?? {};
  const delta: cosmos.DatabaseAccountUpdatePropertiesInput = {};

  const consistency = news.consistencyPolicy ?? {
    defaultConsistencyLevel: "Session",
  };
  const observedConsistency = props.consistencyPolicy;
  if (
    observedConsistency?.defaultConsistencyLevel !== consistency.defaultConsistencyLevel ||
    (consistency.maxStalenessPrefix !== undefined &&
      observedConsistency?.maxStalenessPrefix !== consistency.maxStalenessPrefix) ||
    (consistency.maxIntervalInSeconds !== undefined &&
      observedConsistency?.maxIntervalInSeconds !== consistency.maxIntervalInSeconds)
  ) {
    delta.consistencyPolicy = consistency;
  }

  const locations = desiredLocations(news, location);
  if (locationKey(locations) !== locationKey(props.locations ?? [])) {
    delta.locations = locations;
  }

  // Capabilities are only added: Cosmos may enable some on its own.
  const observedCaps = new Set(
    (props.capabilities ?? []).flatMap((c) => (c.name ? [c.name.toLowerCase()] : [])),
  );
  const missing = (news.capabilities ?? []).filter((c) => !observedCaps.has(c.toLowerCase()));
  if (missing.length > 0) {
    delta.capabilities = [
      ...(props.capabilities ?? []).flatMap((c) => (c.name ? [{ name: c.name }] : [])),
      ...missing.map((name) => ({ name })),
    ];
  }

  const scalars = {
    enableAutomaticFailover: news.enableAutomaticFailover,
    enableMultipleWriteLocations: news.enableMultipleWriteLocations,
    publicNetworkAccess: news.publicNetworkAccess,
    isVirtualNetworkFilterEnabled: news.isVirtualNetworkFilterEnabled,
    networkAclBypass: news.networkAclBypass,
    disableLocalAuth: news.disableLocalAuth,
    disableKeyBasedMetadataWriteAccess: news.disableKeyBasedMetadataWriteAccess,
    minimalTlsVersion: news.minimalTlsVersion ?? "Tls12",
    enableAnalyticalStorage: news.enableAnalyticalStorage,
  } as const;
  for (const key of Object.keys(scalars) as (keyof typeof scalars)[]) {
    const value = scalars[key];
    if (value !== undefined && props[key] !== value) {
      Object.assign(delta, { [key]: value });
    }
  }

  if (news.ipRules !== undefined) {
    const desiredIps = [...news.ipRules].sort();
    const observedIps = (props.ipRules ?? [])
      .flatMap((r) => (r.ipAddressOrRange ? [r.ipAddressOrRange] : []))
      .sort();
    if (desiredIps.join(",") !== observedIps.join(",")) {
      delta.ipRules = desiredIps.map((ipAddressOrRange) => ({
        ipAddressOrRange,
      }));
    }
  }
  if (news.virtualNetworkRules !== undefined) {
    const key = (rules: ReadonlyArray<{ id?: string }>) =>
      rules
        .map((r) => (r.id ?? "").toLowerCase())
        .sort()
        .join(",");
    if (key(news.virtualNetworkRules) !== key(props.virtualNetworkRules ?? [])) {
      delta.virtualNetworkRules = news.virtualNetworkRules;
    }
  }
  if (
    news.totalThroughputLimit !== undefined &&
    props.capacity?.totalThroughputLimit !== news.totalThroughputLimit
  ) {
    delta.capacity = { totalThroughputLimit: news.totalThroughputLimit };
  }
  if (
    news.serverVersion !== undefined &&
    props.apiProperties?.serverVersion !== news.serverVersion
  ) {
    delta.apiProperties = { serverVersion: news.serverVersion };
  }
  if (news.cors !== undefined && canonical(news.cors) !== canonical(props.cors ?? [])) {
    delta.cors = news.cors;
  }
  return delta;
};

const isEmpty = (value: object) => Object.keys(value).length === 0;

export const DatabaseAccountProvider = () =>
  Provider.succeed(DatabaseAccount, {
    stables: [
      "accountName",
      "accountId",
      "resourceGroup",
      "location",
      "kind",
      "documentEndpoint",
      "enableFreeTier",
    ],

    list: Effect.fn(function* () {
      const { subscriptionId } = yield* AzureEnvironment.current;
      const page = yield* collectAll(cosmos.ListDatabaseAccounts, { subscriptionId });
      return (page.value ?? []).flatMap((account) => {
        const group = resourceGroupOf(account.id);
        return hasAnyAlchemyTag(account.tags) && group !== undefined && account.name !== undefined
          ? [toAttrs(group, account.name, account)]
          : [];
      });
    }),

    diff: Effect.fn(function* ({ news, output }) {
      if (output === undefined) return undefined;
      if (!isResolved(news)) return replaceOnMove(news, output, ["resourceGroup", "location"]);
      if (
        news.resourceGroup.toLowerCase() !== output.resourceGroup.toLowerCase() ||
        (news.name !== undefined && news.name !== output.accountName) ||
        (news.location !== undefined && normalizeLocation(news.location) !== output.location) ||
        (news.kind ?? "GlobalDocumentDB") !== output.kind ||
        (news.enableFreeTier ?? false) !== output.enableFreeTier ||
        (news.capacityMode ?? "Provisioned") !==
          capacityModeOf(output.capacityMode, output.capabilities) ||
        createOnly(news.capabilities) !== createOnly(output.capabilities)
      ) {
        return { action: "replace" } as const;
      }
      return undefined;
    }),

    read: Effect.fn(function* ({ id, olds, output }) {
      const { subscriptionId } = yield* AzureEnvironment.current;
      const resourceGroup = output?.resourceGroup ?? olds?.resourceGroup;
      if (resourceGroup === undefined) return undefined;
      const name = output?.accountName ?? olds?.name ?? (yield* createAccountName(id));
      const observed = yield* getAccount(subscriptionId, resourceGroup, name);
      if (observed === undefined) return undefined;
      const attrs = toAttrs(resourceGroup, name, observed);
      return (yield* isOwned(id, observed.tags)) ? attrs : Unowned(attrs);
    }),

    reconcile: Effect.fn(function* ({ id, news, output }) {
      const env = yield* AzureEnvironment.current;
      const { subscriptionId } = env;
      yield* ensureRegistered(subscriptionId, "Microsoft.DocumentDB");
      const resourceGroup = news.resourceGroup;
      const name = news.name ?? output?.accountName ?? (yield* createAccountName(id));
      const location = normalizeLocation(news.location ?? output?.location ?? env.location);
      const tags = yield* desiredTags(id, news.tags);
      const where = {
        subscriptionId,
        resourceGroupName: resourceGroup,
        accountName: name,
      };
      const label = `Cosmos DB account ${name}`;
      const get = getAccount(subscriptionId, resourceGroup, name);
      // Converged once provisioning settled and no delta is left. A PATCH
      // is accepted before the GET reports `Updating`, so `Succeeded` alone
      // can be stale.
      const settle = waitForProvisioned(
        label,
        get,
        (account) => {
          const state = account.properties?.provisioningState;
          if (state !== "Succeeded") return state;
          return isEmpty(propertyDelta(news, location, account)) && !tagsDiffer(account.tags, tags)
            ? "Succeeded"
            : "Updating";
        },
        ACCOUNT_WAIT,
      );

      // Observe.
      let observed = yield* get;

      // Ensure. Creation is a long-running operation.
      if (observed === undefined) {
        const delta = propertyDelta(news, location, {});
        yield* cosmos
          .DatabaseAccountsCreateOrUpdate({
            ...where,
            location,
            tags,
            kind: news.kind ?? "GlobalDocumentDB",
            properties: {
              ...delta,
              databaseAccountOfferType: "Standard",
              locations: desiredLocations(news, location),
              capabilities: (news.capabilities ?? []).map((name) => ({ name })),
              capacityMode: news.capacityMode,
              enableFreeTier: news.enableFreeTier,
            },
          })
          .pipe(
            // A retried PUT can race the create it already started; the
            // account then exists and is awaited below.
            Effect.catchTag("CosmosAccountBeingCreated", () => Effect.void),
          );
        observed = yield* waitForProvisioned(
          label,
          get,
          (account) => account.properties?.provisioningState,
          ACCOUNT_WAIT,
        );
      } else if (observed.properties?.provisioningState !== "Succeeded") {
        observed = yield* waitForProvisioned(
          label,
          get,
          (account) => account.properties?.provisioningState,
          ACCOUNT_WAIT,
        );
      }

      // Sync properties and tags against observed state; PATCH only deltas.
      const delta = propertyDelta(news, location, observed);
      const tagsChanged = tagsDiffer(observed.tags, tags);
      if (!isEmpty(delta) || tagsChanged) {
        // Cosmos rejects a PATCH that changes locations together with other
        // properties, so regions are converged in their own call.
        const { locations, ...rest } = delta;
        if (!isEmpty(rest) || tagsChanged) {
          yield* cosmos
            .UpdateDatabaseAccount({
              ...where,
              tags: tagsChanged ? tags : undefined,
              properties: isEmpty(rest) ? undefined : rest,
            })
            .pipe(Effect.retry(whileAccountBusy));
        }
        if (locations !== undefined) {
          yield* waitForProvisioned(
            label,
            get,
            (account) => account.properties?.provisioningState,
            ACCOUNT_WAIT,
          );
          yield* cosmos
            .UpdateDatabaseAccount({ ...where, properties: { locations } })
            .pipe(Effect.retry(whileAccountBusy));
        }
        observed = yield* settle;
      }

      return toAttrs(resourceGroup, name, observed);
    }),

    delete: Effect.fn(function* ({ output }) {
      const { subscriptionId } = yield* AzureEnvironment.current;
      const get = getAccount(subscriptionId, output.resourceGroup, output.accountName);
      // Cosmos holds an exclusive lock while the account is being created or
      // updated and rejects DELETE with `PreconditionFailed` until then.
      const observed = yield* get;
      const state = observed?.properties?.provisioningState;
      if (state === "Creating" || state === "Updating") {
        yield* get.pipe(
          Effect.repeat({
            until: (account) => {
              const s = account?.properties?.provisioningState;
              return s !== "Creating" && s !== "Updating";
            },
            schedule: Schedule.spaced(ACCOUNT_WAIT.interval),
            times: ACCOUNT_WAIT.times,
          }),
        );
      }
      yield* ignoreNotFound(
        cosmos
          .DeleteDatabaseAccount({
            subscriptionId,
            resourceGroupName: output.resourceGroup,
            accountName: output.accountName,
          })
          .pipe(Effect.retry(whileAccountBusy)),
      );
      yield* waitUntilGone(
        `Cosmos DB account ${output.accountName}`,
        getAccount(subscriptionId, output.resourceGroup, output.accountName),
        ACCOUNT_WAIT,
      );
    }),

    nuke: { dependsOn: ["Azure.Resources.ResourceGroup"] },
  });
