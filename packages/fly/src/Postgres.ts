import {
  diffMigrations,
  migrationsAttrs,
  migrationsInputOf,
  stampedOf,
  type MigrationsInput,
} from "@alchemy.run/sql/Migrations";
import { hashImports } from "@alchemy.run/sql/SqlFile";
import * as machines from "@distilled.cloud/fly-io/machines";
import * as Retry from "@distilled.cloud/fly-io/Retry";
import { OwnedBySomeoneElse, Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import type { Input } from "alchemy/Input";
import * as Output from "alchemy/Output";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { recordsEqual } from "alchemy/Util/equal";
import { reveal } from "alchemy/Util/Redaction";
import * as Config from "effect/Config";
import * as Data from "effect/Data";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import { getAppByName } from "./App.ts";
import { resolveOrgSlug } from "./Environment.ts";
import {
  createFlyResourceName,
  matchesAlchemyPhysicalName,
  sanitizeFlyAppName,
} from "./Metadata.ts";
import { runImports, runPgMigrations } from "./PostgresMigrations.ts";
import type { Providers } from "./Providers.ts";

export { stripSslQueryParams } from "./PostgresMigrations.ts";

export const DEFAULT_POSTGRES_PLAN = "basic";
export const DEFAULT_POSTGRES_USER = "fly-user";
export const DEFAULT_POSTGRES_DATABASE = "fly-db";
export const DATABASE_URL_SECRET = "DATABASE_URL";
export const DIRECT_DATABASE_URL_SECRET = "DIRECT_DATABASE_URL";

export type PostgresPlan =
  | "dev-256"
  | "basic"
  | "starter"
  | "launch"
  | "scale"
  | "performance"
  | (string & {});

export type PostgresPoolMode = machines.CreatePostgresRequestPoolMode | (string & {});

export type PostgresMaintenanceDay =
  | machines.UpdatePostgresMaintenanceWindowRequestDay
  | (string & {});

export interface PostgresMaintenanceWindowProps {
  /** Day of the week the maintenance window starts on. */
  day?: PostgresMaintenanceDay;
  /** Hour of the day (0-23) in the cluster's region timezone. */
  startHour?: number;
  /** Length of the maintenance window in hours (3-8). */
  durationHours?: number;
}

export interface PostgresMaintenanceWindow {
  /** Day of the week the maintenance window starts on. */
  day: string | undefined;
  /** Hour of the day (0-23) in the cluster's region timezone. */
  startHour: number | undefined;
  /** Length of the maintenance window in hours. */
  durationHours: number | undefined;
  /** IANA timezone derived from the cluster's region. */
  timezone: string | undefined;
}

export interface PostgresEndpoint {
  /** Hostname to connect to. */
  host: string | undefined;
  /** TCP port. */
  port: number | undefined;
}

export interface PostgresNodeEndpoints {
  /** Direct (unpooled) connection endpoint. */
  direct?: PostgresEndpoint | undefined;
  /** Pooled (PgBouncer) connection endpoint. */
  pooler?: PostgresEndpoint | undefined;
}

export interface PostgresEndpoints {
  /** Primary node connection endpoints. */
  primary?: PostgresNodeEndpoints | undefined;
  /** Read replica connection endpoints, when present. */
  read?: PostgresNodeEndpoints | undefined;
}

export interface PostgresProps {
  /**
   * Region the cluster lives in (`iad`, `fra`, `sjc`, …). Required.
   * The cluster is regional; a {@link App} is global. Changing it
   * replaces the cluster.
   */
  region: string;
  /**
   * Hardware plan (`dev-256`, `basic`, `starter`, `launch`, `scale`,
   * `Performance`). `dev-256` is 1 shared vCPU / 256 MB RAM / 1 GB disk;
   * `basic` is 2 shared vCPUs / 1 GB RAM / 10 GB disk.
   *
   * @default "basic"
   */
  plan?: PostgresPlan;
  /**
   * Cluster name. If omitted, a unique name is generated from the stack,
   * stage and logical ID. Changing it replaces the cluster.
   */
  name?: string;
  /**
   * Organization slug. Defaults to the current token's org. Changing
   * it replaces the cluster.
   */
  orgSlug?: string;
  /**
   * Initial volume size in GB. Defaults to the plan's starting size
   * (`1` for `dev-256`, `10` for all other plans). Create-only.
   */
  volumeSizeGb?: number;
  /**
   * Enable PostGIS support so PostGIS extensions can be installed.
   * Create-only.
   *
   * @default false
   */
  postgis?: boolean;
  /**
   * Postgres major version (`16`, `17`, or `18`). Defaults to Fly's current
   * default version when omitted. Create-only.
   */
  pgMajorVersion?: number | string;
  /**
   * PgBouncer connection pooler mode (`session` or `transaction`).
   * Create-only.
   */
  poolMode?: PostgresPoolMode;
  /**
   * Weekly maintenance window for plans that support one (`basic` and above).
   * Updated in place via `PATCH /v1/postgres/{id}/maintenance_window`.
   * Plans without a window (such as `dev-256`) reject updates with `422`.
   */
  maintenanceWindow?: PostgresMaintenanceWindowProps;
  /**
   * SQL migrations to apply against the cluster. Accepts a directory
   * path, a `Drizzle.Schema` resource, or `{ dir, table? }`.
   *
   * Bookkeeping always lives in Alchemy's `__alchemy_migrations` table. A
   * database previously migrated by drizzle-kit or Prisma is adopted by a
   * one-way conversion on first deploy: the old tool's applied history is
   * copied into Alchemy's table and the old table is left frozen. No
   * baselining required.
   *
   * Applied over the **direct** (non-PgBouncer) URI. Fly Managed Postgres
   * is reachable on the org private network; deploy-time apply needs a
   * route to that network (a WireGuard peer, `fly mpg proxy`, or a
   * machine already on 6PN).
   *
   * History is forward-only and linear. A new file must sort after every
   * applied one, or the deploy fails with `NonLinearMigrationHistoryError`;
   * an edited or deleted applied file fails with
   * `RewrittenMigrationHistoryError`. Renaming an applied file without
   * changing its contents keeps it applied. See
   * [Migrations](https://alchemy.run/sql/effect-sql/migrations#change-migration-history-safely).
   */
  migrations?: MigrationsInput;
  /**
   * Paths to additional `.sql` files to apply after migrations. Each file
   * is hashed; only files whose contents change are re-applied on
   * subsequent deploys.
   */
  importFiles?: string[];
}

export type Postgres = Resource<
  "Fly.Postgres",
  PostgresProps,
  {
    /** Fly Managed Postgres cluster id. */
    clusterId: string;
    /** Cluster name. */
    name: string;
    /** Observed status (`creating`, `initializing`, `ready`, `deleting`, `deleted`, `failed`). */
    status: string | undefined;
    /** Region the cluster lives in. */
    region: string;
    /** Observed hardware plan. */
    plan: string | undefined;
    /** Organization slug. */
    orgSlug: string | undefined;
    /** Observed disk size in GB. */
    disk: number | undefined;
    /** Whether PostGIS is enabled. */
    postgisEnabled: boolean | undefined;
    /** Observed Postgres major version (`"16"`, `"17"`, `"18"`, …). */
    pgMajorVersion: string | undefined;
    /** Observed CPU class (`shared` or `performance`). */
    cpuKind: string | undefined;
    /** Observed vCPUs per node. */
    cpus: number | undefined;
    /** Observed memory per node in MB. */
    memoryMb: number | undefined;
    /** RFC 3339 creation timestamp. */
    createdAt: string | undefined;
    /** Observed engine string. */
    engine: string | undefined;
    /** Observed replica count. */
    replicas: number | undefined;
    /** Structured direct and pooled connection endpoints returned by Fly. */
    endpoints: PostgresEndpoints | undefined;
    /** Weekly maintenance window when managed or observed. */
    maintenanceWindow: PostgresMaintenanceWindow | undefined;
    /**
     * Redacted direct (non-PgBouncer) Postgres URI. Use this for
     * migrations and session-scoped features. Pass to `Drizzle.Postgres`
     * from a laptop Action; from a {@link Service} prefer
     * {@link ConnectPostgres}. Empty until Fly returns the cluster's
     * credentials, and on clusters found by `list`.
     */
    connectionUri: Redacted.Redacted<string>;
    /**
     * Redacted pooled PgBouncer URI. Prefer {@link ConnectPostgres} from a
     * Service. Empty until Fly returns the cluster's credentials, and on
     * clusters found by `list`.
     */
    pooledConnectionUri: Redacted.Redacted<string>;
    /**
     * Redacted read-replica pooled PgBouncer URI, when Fly publishes a read
     * pooler endpoint for the cluster.
     */
    readPooledConnectionUri: Redacted.Redacted<string> | undefined;
    migrationsDir: string | undefined;
    migrationsTable: string | undefined;
    migrationsHashes: Record<string, string>;
    importHashes: Record<string, string>;
  },
  never,
  Providers,
  PostgresLookup
>;

/**
 * Props for {@link Postgres.lookup}: find a Managed Postgres cluster
 * this stack doesn't manage by its name.
 */
export interface PostgresLookup {
  /** Cluster name. */
  name: string;
  /**
   * Organization slug.
   * @default the current token's org
   */
  orgSlug?: string;
}

/**
 * A Fly.Postgres is a Managed Postgres (MPG) cluster managed through
 * Fly's `/v1/postgres` Machines API. It is billed. Do not wrap unmanaged
 * `fly postgres`.
 *
 * @see https://fly.io/docs/mpg/create-and-connect/
 *
 * ### Create a cluster
 * `region` is required. Alchemy generates a unique name unless you
 * pass one. Omit `name` in tests and CI.
 *
 * **Example:** Generated name
 * ```typescript
 * const db = yield* Fly.Postgres("Db", {
 *   region: "iad",
 * });
 * ```
 *
 * :::caution[Billed]
 * Managed Postgres is billed. `dev-256` is about $4 per month and `basic`
 * is about $38 per month.
 * :::
 *
 * ### Plan and Postgres version
 * `plan` selects the hardware size: `dev-256`, `basic`, `starter`,
 * `launch`, `scale`, or `Performance`. Default is `basic`.
 * `pgMajorVersion` accepts `16`, `17`, or `18`.
 *
 * **Example:** Dev cluster on Postgres 18
 * ```typescript
 * const db = yield* Fly.Postgres("Db", {
 *   region: "iad",
 *   plan: "dev-256",
 *   pgMajorVersion: 18,
 *   poolMode: "transaction",
 * });
 * ```
 *
 * :::note[Create-only]
 * Changing `plan`, `volumeSizeGb`, `postgis`, `pgMajorVersion`, or
 * `poolMode` later is ignored. Fly has no cluster resize API.
 * :::
 *
 * ### Region
 * The cluster is regional. An {@link App} is global. Pass `region`
 * on the cluster, not on the App.
 *
 * **Example:** Pin a region
 * ```typescript
 * const db = yield* Fly.Postgres("Db", {
 *   region: "lhr",
 * });
 * ```
 *
 * :::caution[Changing `region` replaces the cluster]
 * A new cluster is created in the new region. The old cluster is
 * deleted. Data is not copied.
 * :::
 *
 * ### Volume size
 * `volumeSizeGb` is the initial disk. When omitted, Fly defaults to
 * 1 GB on `dev-256` and 10 GB on other plans.
 *
 * **Example:** 20 GB
 * ```typescript
 * const db = yield* Fly.Postgres("Db", {
 *   region: "iad",
 *   volumeSizeGb: 20,
 * });
 * ```
 *
 * ### PostGIS
 * `postgis: true` installs PostGIS packages at create time so PostGIS
 * extensions can be enabled in any database on the cluster.
 *
 * **Example:** Enable PostGIS
 * ```typescript
 * const db = yield* Fly.Postgres("Db", {
 *   region: "iad",
 *   plan: "dev-256",
 *   postgis: true,
 * });
 * ```
 *
 * ### Maintenance window
 * Plans with a scheduled maintenance window (`basic` and above) can
 * update the weekly window in place.
 *
 * **Example:** Pin a weekly window
 * ```typescript
 * const db = yield* Fly.Postgres("Db", {
 *   region: "iad",
 *   plan: "basic",
 *   maintenanceWindow: {
 *     day: "sunday",
 *     startHour: 3,
 *     durationHours: 4,
 *   },
 * });
 * ```
 *
 * ### Connect from a Service
 * Yield `ConnectPostgres` inside init. Provide
 * {@link ConnectPostgresHttp}. Pass `conn.connectionString` to
 * `Drizzle.Postgres` or `SQL.Postgres`.
 *
 * **Example:** Bind and query
 * ```typescript
 * import * as Drizzle from "@alchemy.run/drizzle/Postgres";
 * import * as HttpServerResponse from "effect/http/HttpServerResponse";
 *
 * export default class Api extends Fly.Service<Api>()(
 *   "Api",
 *   { app: Site, main: import.meta.url, port: 3000 },
 *   Effect.gen(function* () {
 *     const conn = yield* Fly.ConnectPostgres(Db);
 *     const db = yield* Drizzle.Postgres(conn.connectionString);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const rows = yield* db.execute("select 1 as ok");
 *         return HttpServerResponse.json({ rows });
 *       }),
 *     };
 *   }).pipe(Effect.provide(Fly.ConnectPostgresHttp)),
 * ) {}
 * ```
 *
 * ### Connection URIs are Redacted
 * `connectionUri`, `pooledConnectionUri`, and `readPooledConnectionUri`
 * are `Redacted<string>`, so state encryption seals them and logs print
 * `<redacted>`. Bound into a {@link Service} that owns its App (directly
 * or through {@link ConnectPostgres}), they are stored as App secrets
 * rather than plain Machine env vars. Anywhere a plain string is expected,
 * unwrap them with `Redacted.value`.
 *
 * **Example:** Bind the URI into env
 * ```typescript
 * const db = yield* Fly.Postgres("Db", { region: "iad" });
 * const worker = yield* Fly.Service("Worker", {
 *   context: "./worker",
 *   env: { DATABASE_URL: db.pooledConnectionUri }, // App secret; plain string in process.env
 * });
 * ```
 *
 * **Example:** Read the plain URI at deploy time
 * ```typescript
 * import * as Output from "alchemy/Output";
 * import * as Redacted from "effect/Redacted";
 *
 * const db = yield* Fly.Postgres("Db", { region: "iad" });
 * const url = db.connectionUri.pipe(Output.map(Redacted.value));
 * ```
 *
 * ### Migrations
 * Pass a directory, `{ dir, table? }`, or a `Drizzle.Schema` resource.
 * Alchemy applies pending files on deploy over the direct URI.
 *
 * **Example:** Directory
 * ```typescript
 * const db = yield* Fly.Postgres("Db", {
 *   region: "iad",
 *   migrations: "./migrations",
 * });
 * ```
 *
 * **Example:** Drizzle.Schema
 * ```typescript
 * const schema = yield* Drizzle.Schema("app-schema", {
 *   schema: "./src/schema.ts",
 *   out: "./migrations",
 * });
 *
 * const db = yield* Fly.Postgres("Db", {
 *   region: "iad",
 *   migrations: schema,
 * });
 * ```
 *
 * ### Looking up an existing cluster
 * `Postgres.lookup` references a cluster Alchemy doesn't manage (created
 * with `fly mpg create` or by another stack). It is read during
 * plan/deploy, never created, updated or deleted, and its connection URIs
 * come from Fly like a declared cluster's.
 *
 * **Example:** Connect to an existing cluster
 * ```typescript
 * const db = Fly.Postgres.lookup({ name: "my-db" });
 * const sql = yield* Fly.ConnectPostgres(db);
 * ```
 *
 * @resource
 * @product Postgres
 */
export const Postgres = Resource<Postgres>("Fly.Postgres");

export class PostgresNotCreated extends Data.TaggedError("Fly.PostgresNotCreated")<{
  resourceName: string;
  orgSlug: string;
}> {}

export class PostgresCreateFailed extends Data.TaggedError("Fly.PostgresCreateFailed")<{
  clusterId: string;
  status: string;
}> {}

export class PostgresCredentialsMissing extends Data.TaggedError("Fly.PostgresCredentialsMissing")<{
  clusterId: string;
}> {}

export class PostgresAttachmentFailed extends Data.TaggedError("Fly.PostgresAttachmentFailed")<{
  clusterId: string;
  appName: string;
}> {}

interface PostgresClusterObservation {
  data: machines.PostgresCluster;
  credentials: machines.PostgresUserCredentials | undefined;
}

const backoff = Schedule.min([
  Schedule.exponential(Duration.millis(500), 1.5),
  Schedule.spaced(Duration.seconds(5)),
]);

const readySchedule = Schedule.min([
  Schedule.exponential(Duration.seconds(1), 1.5),
  Schedule.spaced(Duration.seconds(4)),
]);

const isFailedStatus = (status: string | undefined): status is "failed" | "error" =>
  status === "failed" || status === "error";

/** Redacts a URI the Fly API returned; an empty one counts as missing. */
const redact = (uri: string | undefined): Redacted.Redacted<string> | undefined =>
  uri !== undefined && uri.length > 0 ? Redacted.make(uri) : undefined;

/**
 * Re-seals a URI carried over from state. State written before the URIs
 * were Redacted holds a plain string at runtime, so it is revealed first.
 */
const reseal = (
  uri: Redacted.Redacted<string> | undefined,
): Redacted.Redacted<string> | undefined => redact(uri === undefined ? undefined : reveal(uri));

const isLiveCluster = <T extends { id?: string; status?: string }>(
  cluster: T | undefined,
): cluster is T =>
  cluster !== undefined && (cluster.id ?? "").length > 0 && cluster.status !== "deleted";

const buildPostgresUri = (
  endpoint: machines.PostgresEndpoint | undefined,
  credentials: machines.PostgresUserCredentials | undefined,
  database: string = DEFAULT_POSTGRES_DATABASE,
): string | undefined => {
  const host = endpoint?.host;
  const username = credentials?.username;
  const password = reveal(credentials?.password);
  if (
    host === undefined ||
    host.length === 0 ||
    username === undefined ||
    username.length === 0 ||
    password === undefined ||
    password.length === 0
  ) {
    return undefined;
  }
  const port = endpoint?.port ?? 5432;
  return `postgresql://${encodeURIComponent(username)}:${encodeURIComponent(password)}@${host}:${port}/${encodeURIComponent(database)}?sslmode=require`;
};

const getLiveCluster = (clusterId: string) =>
  machines.getPostgres({ postgres_cluster_id: clusterId }).pipe(
    Effect.map((res) => (isLiveCluster(res.data) ? res.data : undefined)),
    Effect.catchTag("NotFound", () => Effect.undefined),
  );

const credentialsUri = (observation: PostgresClusterObservation | undefined): string | undefined =>
  buildPostgresUri(observation?.data.endpoints?.primary?.pooler, observation?.credentials);

const directUri = (
  cluster: machines.PostgresCluster | undefined,
  credentials: machines.PostgresUserCredentials | undefined,
): string | undefined => buildPostgresUri(cluster?.endpoints?.primary?.direct, credentials);

const readPooledUri = (
  cluster: machines.PostgresCluster | undefined,
  credentials: machines.PostgresUserCredentials | undefined,
): string | undefined => buildPostgresUri(cluster?.endpoints?.read?.pooler, credentials);

const mapNodeEndpoints = (
  node: machines.PostgresNodeEndpoints | undefined,
): PostgresNodeEndpoints | undefined => {
  if (node === undefined) return undefined;
  return {
    ...(node.direct !== undefined
      ? { direct: { host: node.direct.host, port: node.direct.port } }
      : {}),
    ...(node.pooler !== undefined
      ? { pooler: { host: node.pooler.host, port: node.pooler.port } }
      : {}),
  };
};

const mapEndpoints = (
  endpoints: machines.PostgresClusterEndpoints | undefined,
): PostgresEndpoints | undefined => {
  if (endpoints === undefined) return undefined;
  return {
    ...(endpoints.primary !== undefined ? { primary: mapNodeEndpoints(endpoints.primary) } : {}),
    ...(endpoints.read !== undefined ? { read: mapNodeEndpoints(endpoints.read) } : {}),
  };
};

const mapMaintenanceWindow = (
  window: machines.ShowPostgresMaintenanceWindowResponseData | null | undefined,
): PostgresMaintenanceWindow | undefined => {
  if (window === null || window === undefined) return undefined;
  return {
    day: window.day,
    startHour: window.start_hour,
    durationHours: window.duration_hours,
    timezone: window.timezone,
  };
};

const maintenanceWindowChanged = (
  desired: PostgresMaintenanceWindowProps | undefined,
  current: PostgresMaintenanceWindow | undefined,
): boolean => {
  if (desired === undefined) return false;
  if (
    desired.day === undefined &&
    desired.startHour === undefined &&
    desired.durationHours === undefined
  ) {
    return false;
  }
  if (current === undefined) return true;
  if (desired.day !== undefined && desired.day !== current.day) return true;
  if (desired.startHour !== undefined && desired.startHour !== current.startHour) return true;
  if (desired.durationHours !== undefined && desired.durationHours !== current.durationHours) {
    return true;
  }
  return false;
};

type AttrFallback = {
  name?: string;
  orgSlug?: string;
  connectionUri?: Redacted.Redacted<string>;
  pooledConnectionUri?: Redacted.Redacted<string>;
  readPooledConnectionUri?: Redacted.Redacted<string> | undefined;
  maintenanceWindow?: PostgresMaintenanceWindow | undefined;
  migrationsDir?: string | undefined;
  migrationsTable?: string | undefined;
  migrationsHashes?: Record<string, string>;
  importHashes?: Record<string, string>;
};

const toAttrs = (
  cluster: machines.PostgresCluster,
  fallback?: AttrFallback,
  credentials?: machines.PostgresUserCredentials,
  maintenanceWindow?: PostgresMaintenanceWindow,
): Postgres["Attributes"] => ({
  clusterId: cluster.id ?? "",
  name: cluster.name ?? fallback?.name ?? "",
  status: cluster.status,
  region: cluster.region ?? "",
  plan: cluster.plan,
  orgSlug: cluster.organization?.slug ?? fallback?.orgSlug,
  disk: cluster.disk_size_gb,
  postgisEnabled: cluster.postgis_enabled,
  pgMajorVersion: cluster.pg_major_version,
  cpuKind: cluster.cpu_kind,
  cpus: cluster.cpus,
  memoryMb: cluster.memory_mb,
  createdAt: cluster.created_at,
  engine: "postgres",
  replicas: cluster.replicas,
  endpoints: mapEndpoints(cluster.endpoints),
  maintenanceWindow: maintenanceWindow ?? fallback?.maintenanceWindow,
  connectionUri:
    redact(directUri(cluster, credentials)) ?? reseal(fallback?.connectionUri) ?? Redacted.make(""),
  pooledConnectionUri:
    redact(buildPostgresUri(cluster.endpoints?.primary?.pooler, credentials)) ??
    reseal(fallback?.pooledConnectionUri) ??
    Redacted.make(""),
  readPooledConnectionUri:
    redact(readPooledUri(cluster, credentials)) ?? reseal(fallback?.readPooledConnectionUri),
  migrationsDir: fallback?.migrationsDir,
  migrationsTable: fallback?.migrationsTable,
  migrationsHashes: fallback?.migrationsHashes ?? {},
  importHashes: fallback?.importHashes ?? {},
});

const resolveName = (id: string, name: string | undefined, existing?: string) =>
  Effect.gen(function* () {
    if (name !== undefined) return sanitizeFlyAppName(name);
    if (existing !== undefined) return existing;
    return yield* createFlyResourceName(id);
  });

const getDefaultCredentials = (clusterId: string) =>
  machines
    .postgresUsersCredentials({
      postgres_cluster_id: clusterId,
      username: DEFAULT_POSTGRES_USER,
    })
    .pipe(
      Effect.map((res) => res.data),
      Effect.catchTag(["NotFound", "BadRequest", "Gone"], () => Effect.undefined),
    );

const getClusterResponse = (clusterId: string) =>
  Effect.gen(function* () {
    const cluster = yield* getLiveCluster(clusterId);
    if (cluster === undefined) return undefined;
    const credentials =
      cluster.status === "ready" || cluster.endpoints?.primary !== undefined
        ? yield* getDefaultCredentials(clusterId)
        : undefined;
    return { data: cluster, credentials } satisfies PostgresClusterObservation;
  });

const getMaintenanceWindow = (clusterId: string) =>
  machines.getPostgresMaintenanceWindow({ postgres_cluster_id: clusterId }).pipe(
    Effect.map((res) => mapMaintenanceWindow(res.data)),
    Effect.catchTag("NotFound", () => Effect.undefined),
  );

const syncMaintenanceWindow = Effect.fn(function* (
  clusterId: string,
  desired: PostgresMaintenanceWindowProps,
) {
  const current = yield* getMaintenanceWindow(clusterId);
  if (!maintenanceWindowChanged(desired, current)) {
    return current;
  }
  const updated = yield* machines.updatePostgresMaintenanceWindow({
    postgres_cluster_id: clusterId,
    ...(desired.day !== undefined ? { day: desired.day } : {}),
    ...(desired.startHour !== undefined ? { start_hour: desired.startHour } : {}),
    ...(desired.durationHours !== undefined ? { duration_hours: desired.durationHours } : {}),
  });
  return mapMaintenanceWindow(updated.data);
});

const listOrgClusters = (orgSlug: string) =>
  machines.listPostgres({ org_slug: orgSlug }).pipe(
    Effect.map((res) => (res.data ?? []).filter((row) => isLiveCluster(row))),
    Effect.catchTag("NotFound", () => Effect.succeed([] as machines.PostgresClusterSummary[])),
  );

const findByName = (orgSlug: string, name: string, options?: { region?: string }) =>
  listOrgClusters(orgSlug).pipe(
    Effect.map((rows) =>
      rows.find(
        (row) =>
          row.name === name && (options?.region === undefined || row.region === options.region),
      ),
    ),
  );

const isReadyWithCredentials = (
  res: PostgresClusterObservation | undefined,
): res is PostgresClusterObservation => {
  if (res?.data.status !== "ready") return false;
  const pooled = credentialsUri(res);
  const direct = directUri(res.data, res.credentials);
  return pooled !== undefined && pooled.length > 0 && direct !== undefined && direct.length > 0;
};

const waitUntilReadyWithCredentials = (clusterId: string, initial?: PostgresClusterObservation) => {
  if (isReadyWithCredentials(initial)) {
    return Effect.succeed<PostgresClusterObservation | undefined>(initial);
  }
  return getClusterResponse(clusterId).pipe(
    Effect.flatMap((res) => {
      const status = res?.data.status;
      if (isFailedStatus(status)) {
        return Effect.fail(
          new PostgresCreateFailed({
            clusterId,
            status,
          }),
        );
      }
      return Effect.succeed(res);
    }),
    // Fly Managed Postgres provisioning takes 50-130s under concurrent load.
    Effect.repeat({
      schedule: readySchedule,
      until: (res) => isReadyWithCredentials(res),
      times: 45,
    }),
  );
};

const waitUntilGone = (clusterId: string) =>
  machines.getPostgres({ postgres_cluster_id: clusterId }).pipe(
    Effect.map((res) => res.data === undefined || res.data.status === "deleted"),
    Effect.catchTag("NotFound", () => Effect.succeed(true)),
    Effect.repeat({
      schedule: Schedule.min([Schedule.exponential("250 millis"), Schedule.spaced("2 seconds")]),
      until: (gone) => gone,
      times: 10,
    }),
  );

const desiredPlan = (plan: PostgresPlan | undefined) => plan ?? DEFAULT_POSTGRES_PLAN;

const pgMajor = (value: number | string | undefined) =>
  value === undefined ? undefined : String(value);

const secretVersion = (res: { version?: number; Version?: number } | undefined) =>
  res?.version ?? res?.Version;

const putSecretValues = (appName: string, values: Record<string, Redacted.Redacted<string>>) =>
  machines
    .updateSecrets({
      app_name: appName,
      values,
    })
    .pipe(Effect.map(secretVersion));

class PostgresCredentialsPending extends Data.TaggedError("Fly.PostgresCredentialsPending")<{
  clusterId: string;
}> {}

/**
 * Write `DATABASE_URL` (and `DIRECT_DATABASE_URL` if present) onto an
 * App and record the Managed Postgres attachment via
 * `POST /v1/postgres/{id}/attachments`. Called from {@link Service}
 * reconcile when {@link ConnectPostgres} binds a cluster.
 */
export const attachPostgresSecrets = Effect.fn(function* (
  appName: string,
  clusterId: string,
  variableName: string = DATABASE_URL_SECRET,
) {
  if (appName.length === 0 || clusterId.length === 0) return undefined;
  const creds = yield* getClusterResponse(clusterId).pipe(
    Effect.flatMap((res) => {
      const uri = credentialsUri(res);
      if (uri !== undefined && uri.length > 0) {
        return Effect.succeed({
          uri,
          direct: directUri(res?.data, res?.credentials),
        });
      }
      return Effect.fail(new PostgresCredentialsPending({ clusterId }));
    }),
    Effect.retry({
      while: (e) => e._tag === "Fly.PostgresCredentialsPending",
      times: 10,
      schedule: backoff,
    }),
    Effect.catchTag("Fly.PostgresCredentialsPending", () => Effect.undefined),
  );
  if (creds === undefined) {
    return yield* new PostgresCredentialsMissing({ clusterId });
  }
  const values: Record<string, Redacted.Redacted<string>> = {
    [variableName]: Redacted.make(creds.uri),
  };
  if (creds.direct !== undefined && variableName !== DIRECT_DATABASE_URL_SECRET) {
    values[DIRECT_DATABASE_URL_SECRET] = Redacted.make(creds.direct);
  }
  const version = yield* putSecretValues(appName, values);
  yield* machines
    .createPostgresAttachment({
      postgres_cluster_id: clusterId,
      app_name: appName,
    })
    .pipe(
      Effect.asVoid,
      // New apps can take a moment to propagate before attachment lookup sees them.
      Effect.retry({
        while: (e) => e._tag === "NotFound",
        times: 8,
        schedule: backoff,
      }),
      Effect.timeout("40 seconds"),
      Effect.catchTag(
        "NotFound",
        () =>
          new PostgresAttachmentFailed({
            clusterId,
            appName,
          }),
      ),
    );
  return version;
});

const rootDir = Effect.sync(() => process.cwd());

export const PostgresProvider = () =>
  Provider.succeed(Postgres, {
    stables: ["clusterId", "name", "region", "orgSlug"],
    nuke: { dependsOn: ["Fly.App"] },

    diff: Effect.fn(function* ({ news, output }) {
      if (
        news === undefined ||
        output === undefined ||
        Output.isExpr(news) ||
        Config.isConfig(news)
      ) {
        return undefined;
      }
      // TypeScript cannot narrow Input<PostgresProps> to per-field Inputs after Output.isExpr / Config.isConfig.
      const fields = news as { [K in keyof PostgresProps]?: Input<PostgresProps[K]> };
      const nextName =
        fields.name !== undefined && isResolved(fields.name) ? fields.name : undefined;
      if (nextName !== undefined && sanitizeFlyAppName(nextName) !== output.name) {
        return { action: "replace" as const };
      }
      const nextRegion =
        fields.region !== undefined && isResolved(fields.region) ? fields.region : undefined;
      if (nextRegion !== undefined && nextRegion !== output.region) {
        return { action: "replace" as const };
      }
      const nextOrgSlug =
        fields.orgSlug !== undefined && isResolved(fields.orgSlug) ? fields.orgSlug : undefined;
      if (nextOrgSlug !== undefined && nextOrgSlug !== output.orgSlug) {
        return { action: "replace" as const };
      }
      // State written before the URIs were Redacted holds them as plain
      // strings, password included. Re-observe so they are stored Redacted.
      if (
        !Redacted.isRedacted(output.connectionUri) ||
        !Redacted.isRedacted(output.pooledConnectionUri)
      ) {
        return { action: "update" as const };
      }
      if (!isResolved(news)) return undefined;
      if (maintenanceWindowChanged(news.maintenanceWindow, output.maintenanceWindow)) {
        return { action: "update" as const };
      }
      if (yield* diffMigrations({ news, output })) {
        return { action: "update" as const };
      }
      if (news.importFiles?.length) {
        const newHashes = yield* hashImports(news.importFiles, yield* rootDir);
        if (!recordsEqual(newHashes, output.importHashes ?? {})) {
          return { action: "update" as const };
        }
      }
      return undefined;
    }),

    lookup: Effect.fn(function* ({ name, orgSlug }) {
      const org = orgSlug ?? (yield* resolveOrgSlug());
      const found = yield* findByName(org, name);
      if (found === undefined) return undefined;
      const hydrated = found.id !== undefined ? yield* getClusterResponse(found.id) : undefined;
      return toAttrs(hydrated?.data ?? found, { name, orgSlug: org }, hydrated?.credentials);
    }),

    read: Effect.fn(function* ({ id, olds, output }) {
      if (output?.clusterId !== undefined && output.clusterId.length > 0) {
        const found = yield* getClusterResponse(output.clusterId);
        if (found === undefined) return undefined;
        const maintenanceWindow =
          olds?.maintenanceWindow !== undefined || output.maintenanceWindow !== undefined
            ? yield* getMaintenanceWindow(output.clusterId)
            : undefined;
        return toAttrs(found.data, output, found.credentials, maintenanceWindow);
      }
      const name = yield* resolveName(id, olds?.name, output?.name);
      const orgSlug = olds?.orgSlug ?? output?.orgSlug ?? (yield* resolveOrgSlug());
      const byName = yield* findByName(orgSlug, name, { region: olds?.region });
      if (byName === undefined) return undefined;
      const hydrated = byName.id !== undefined ? yield* getClusterResponse(byName.id) : undefined;
      const cluster = hydrated?.data ?? byName;
      const maintenanceWindow =
        olds?.maintenanceWindow !== undefined && cluster.id !== undefined
          ? yield* getMaintenanceWindow(cluster.id)
          : undefined;
      const attrs = toAttrs(
        cluster,
        { ...output, name, orgSlug },
        hydrated?.credentials,
        maintenanceWindow,
      );
      return matchesAlchemyPhysicalName(name) ? attrs : Unowned(attrs);
    }),

    list: Effect.fn(function* () {
      const orgSlug = yield* resolveOrgSlug();
      const rows = yield* listOrgClusters(orgSlug);
      return rows.flatMap((cluster) => {
        if (!matchesAlchemyPhysicalName(cluster.name)) return [];
        return [
          toAttrs(cluster, {
            orgSlug,
            migrationsDir: undefined,
            migrationsTable: undefined,
            migrationsHashes: {},
            importHashes: {},
          }),
        ];
      });
    }),

    reconcile: Effect.fn(function* ({ id, news, output }) {
      const props = news ?? ({} as PostgresProps);
      const name = yield* resolveName(id, props.name, output?.name);
      const orgSlug = props.orgSlug ?? (yield* resolveOrgSlug());
      const region = props.region ?? output?.region;

      const initialResponse: PostgresClusterObservation | undefined =
        output?.clusterId !== undefined && output.clusterId.length > 0
          ? yield* getClusterResponse(output.clusterId)
          : undefined;
      let current: machines.PostgresCluster | undefined = initialResponse?.data;
      if (current === undefined && (output === undefined || output.clusterId.length === 0)) {
        current = yield* findByName(orgSlug, name, { region });
      }
      if (output === undefined && current !== undefined && !matchesAlchemyPhysicalName(name)) {
        return yield* new OwnedBySomeoneElse({
          resourceType: "Fly.Postgres",
          logicalId: id,
          physicalName: `${orgSlug}/${name}`,
          message: `Fly Postgres cluster '${name}' in org '${orgSlug}' already exists. Re-run with --adopt to take it over.`,
        });
      }

      if (current === undefined) {
        if (region === undefined || region.length === 0) {
          return yield* new PostgresNotCreated({ resourceName: name, orgSlug });
        }
        // POST /v1/postgres enforces no name uniqueness, so never auto-retry a timeout into a duplicate cluster.
        const created = yield* machines
          .createPostgres({
            org_slug: orgSlug,
            name,
            region,
            plan: desiredPlan(props.plan),
            ...(props.volumeSizeGb !== undefined
              ? { disk_size_gb: Math.max(1, props.volumeSizeGb) }
              : {}),
            ...(props.postgis !== undefined ? { postgis_enabled: props.postgis } : {}),
            ...(props.pgMajorVersion !== undefined
              ? { pg_major_version: pgMajor(props.pgMajorVersion) }
              : {}),
            ...(props.poolMode !== undefined ? { pool_mode: props.poolMode } : {}),
          })
          .pipe(
            Retry.none,
            Effect.map((res) => res.data),
          );
        current = isLiveCluster(created) ? created : yield* findByName(orgSlug, name, { region });
      }

      if (current === undefined || current.id === undefined) {
        return yield* new PostgresNotCreated({ resourceName: name, orgSlug });
      }
      const clusterId = current.id;

      const currentStatus = current.status;
      if (isFailedStatus(currentStatus)) {
        return yield* new PostgresCreateFailed({
          clusterId,
          status: currentStatus,
        });
      }

      const observed = yield* waitUntilReadyWithCredentials(clusterId, initialResponse);
      const cluster = observed?.data ?? current;
      const credentials = observed?.credentials;

      const maintenanceWindow =
        props.maintenanceWindow !== undefined
          ? yield* syncMaintenanceWindow(clusterId, props.maintenanceWindow)
          : output?.maintenanceWindow;

      const migrationUri =
        directUri(cluster, credentials) ??
        buildPostgresUri(cluster.endpoints?.primary?.pooler, credentials);

      const migrationsInput = migrationsInputOf(props);
      if (migrationsInput && (migrationUri === undefined || migrationUri.length === 0)) {
        return yield* new PostgresCredentialsMissing({ clusterId });
      }
      const connectionUri = migrationUri !== undefined ? Redacted.make(migrationUri) : undefined;
      const migrations =
        migrationsInput && connectionUri !== undefined
          ? yield* runPgMigrations({
              connectionUri,
              input: migrationsInput,
              stamped: stampedOf(output),
            })
          : undefined;
      const importHashes =
        props.importFiles?.length && connectionUri !== undefined
          ? yield* runImports(
              connectionUri,
              props.importFiles,
              yield* rootDir,
              output?.importHashes ?? {},
            )
          : (output?.importHashes ?? {});

      return {
        ...toAttrs(cluster, { name, orgSlug, ...output }, credentials, maintenanceWindow),
        ...migrationsAttrs({
          input: migrationsInput,
          run: migrations,
          output,
        }),
        importHashes,
      };
    }),

    delete: Effect.fn(function* ({ output }) {
      const clusterId = output.clusterId;
      if (clusterId.length === 0) return;
      const observed = yield* getLiveCluster(clusterId);
      const apps = observed?.attached_apps ?? [];
      yield* Effect.forEach(
        apps,
        (app) => {
          const appName = app.name;
          if (appName === undefined || appName.length === 0) {
            return Effect.void;
          }
          return Effect.gen(function* () {
            const liveApp = yield* getAppByName(appName);
            yield* machines
              .deletePostgresAttachment({
                postgres_cluster_id: clusterId,
                app_name: appName,
              })
              .pipe(Effect.catchTag(["NotFound", "Gone"], () => Effect.void));
            if (liveApp === undefined) return;
            yield* Effect.forEach(
              [DATABASE_URL_SECRET, DIRECT_DATABASE_URL_SECRET],
              (secretName) =>
                machines
                  .deleteSecret({
                    app_name: appName,
                    secret_name: secretName,
                  })
                  .pipe(Effect.catchTag("NotFound", () => Effect.void)),
              { concurrency: 2 },
            );
          });
        },
        { concurrency: 4 },
      );
      yield* machines
        .deletePostgres({ postgres_cluster_id: clusterId })
        .pipe(Effect.catchTag(["NotFound", "Gone"], () => Effect.void));
      yield* waitUntilGone(clusterId);
    }),
  });
