import { randomBytes } from "node:crypto";
import { Query, type UnwrapPlan } from "@distilled.cloud/core/query";
import {
  Railway,
  type ServiceCreateInput,
  type ServiceInstance,
  type ServiceInstanceUpdateInput,
  type Service as RailwayService,
  type TCPProxy,
  type TCPProxyCreateInput,
  type VariableUpsertInput,
  type VolumeCreateInput,
  type VolumeInstance,
  type VolumeInstanceUpdateInput,
  type VolumeState,
} from "@distilled.cloud/railway";
import { Unowned, stripUnowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { reveal } from "alchemy/Util/Redaction";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import {
  addServiceInstance,
  awaitsFirstDeployment,
  environmentServiceInstances,
  environmentVolumes,
  projectServices,
  sharedWithOtherEnvironments,
  waitForFirstDeployment,
  waitUntilDeleted,
} from "./GraphQL.ts";
import { serviceLogs, serviceTail } from "./internal/Logs.ts";
import { createRailwayName, matchesAlchemyPhysicalName } from "./Metadata.ts";
import { ownedProjects, type Project } from "./Project.ts";
import type { Providers } from "./Providers.ts";
import {
  readServiceImageUpdates,
  syncServiceImageUpdates,
  validateImageUpdates,
  type ImageUpdates,
  type ObservedImageUpdates,
} from "./ServiceImageUpdates.ts";
import { readServiceRegion, syncServiceRegion } from "./ServiceRegion.ts";
import { waitOutVolumeCreateThrottle, withEnvironmentConfigLock } from "./transient.ts";

/**
 * A resource-valued prop: the resource itself, or an Effect that produces
 * it (so `yield* Project(...)` and `Project(...)` both type-check).
 */
type Ref<T> = T | Effect.Effect<T, never, Providers>;

export const DEFAULT_POSTGRES_IMAGE = "ghcr.io/railwayapp-templates/postgres-ssl:16";
export const DEFAULT_POSTGRES_USER = "postgres";
export const DEFAULT_POSTGRES_DATABASE = "railway";
export const POSTGRES_PORT = 5432;
export const POSTGRES_MOUNT_PATH = "/var/lib/postgresql/data";
export const POSTGRES_PGDATA = "/var/lib/postgresql/data/pgdata";
import { DATABASE_PUBLIC_URL_SECRET, DATABASE_URL_SECRET } from "./ConnectPostgres.ts";

const serviceFields = <E>(service: Query<RailwayService, E>) => ({
  id: service.id,
  name: service.name,
  deletedAt: service.deletedAt,
});
const attributeInstanceFields = <E>(instance: Query<ServiceInstance, E>) => ({
  source: instance.source.pipe(Query.map((source) => ({ image: source.image }))),
  region: instance.region,
  latestDeployment: instance.latestDeployment.pipe(
    Query.map((deployment) => ({ id: deployment.id, status: deployment.status })),
  ),
});
const instanceFields = <E>(instance: Query<ServiceInstance, E>) => ({
  ...attributeInstanceFields(instance),
  deletedAt: instance.deletedAt,
  sleepApplication: instance.sleepApplication,
});
const volumeFields = <E>(instance: Query<VolumeInstance, E>) => ({
  id: instance.id,
  volumeId: instance.volumeId,
  environmentId: instance.environmentId,
  serviceId: instance.serviceId,
  deletedAt: instance.deletedAt,
  isPendingDeletion: instance.isPendingDeletion,
  state: instance.state,
  mountPath: instance.mountPath,
  volume: { id: instance.volume.id, name: instance.volume.name },
});
const proxyFields = <E>(proxy: Query<TCPProxy, E>) => ({
  id: proxy.id,
  applicationPort: proxy.applicationPort,
  deletedAt: proxy.deletedAt,
  syncStatus: proxy.syncStatus,
  domain: proxy.domain,
  proxyPort: proxy.proxyPort,
});
type CloudService = UnwrapPlan<ReturnType<typeof serviceFields>>;
type AttributeInstance = UnwrapPlan<ReturnType<typeof attributeInstanceFields>>;
type ServiceInstanceResponse = UnwrapPlan<ReturnType<typeof instanceFields>>;
type CloudInstance = UnwrapPlan<ReturnType<typeof volumeFields>>;
type CloudProxy = UnwrapPlan<ReturnType<typeof proxyFields>>;

export { DATABASE_PUBLIC_URL_SECRET, DATABASE_URL_SECRET };

/**
 * Environment identity Postgres is deployed into. Accepts a
 * `Railway.Project` (its primary environment), a `Railway.Environment`,
 * or an `{ environmentId }` stub.
 */
export type PostgresEnvironment = { readonly environmentId: string };

export interface PostgresProps {
  /**
   * Parent Railway Project. Accepts a `Railway.Project` or an Effect
   * that produces one. Changing the Project replaces Postgres.
   */
  project: Ref<Project>;
  /**
   * Environment to deploy into. Accepts a `Railway.Project` (primary
   * environment), a `Railway.Environment`, or `{ environmentId }`.
   * Defaults to the project's primary environment. Changing it replaces
   * Postgres.
   */
  environment?: Ref<PostgresEnvironment>;
  /**
   * Service name. Unique per Project. If omitted, a unique name is
   * generated from the stack, stage and logical ID. Used as the private
   * hostname `{name}.railway.internal`. Changing it updates in place.
   */
  name?: string;
  /**
   * Postgres image. Defaults to `ghcr.io/railwayapp-templates/postgres-ssl:16`
   * on create. When omitted on an existing or adopted database, the observed
   * image is kept rather than downgraded.
   *
   * @default "ghcr.io/railwayapp-templates/postgres-ssl:16"
   */
  image?: string;
  /**
   * Image update policy (`source.autoUpdates`): which new versions of
   * {@link image} Railway takes, how it compares tags, and the weekly UTC
   * windows in which it may apply them. Railway supports it only for Docker
   * Hub and GHCR images.
   *
   * Omit to leave the current policy alone. Fields you set are converged;
   * fields you leave out keep Railway's value. To clear a schedule (apply
   * updates at any time) pass `schedule: []`. Changing the policy does not
   * redeploy the database.
   */
  imageUpdates?: ImageUpdates;
  /**
   * Region for the service instance and volume (`us-west2`, `us-east4`,
   * …). If omitted, Railway picks the default. Changing it replaces
   * Postgres.
   */
  region?: string;
  /**
   * Superuser name. Create-only (used at `initdb`).
   *
   * @default "postgres"
   */
  user?: string;
  /**
   * Superuser password. Wrap with `Redacted.make(...)`. If omitted, a
   * password is generated on first create and stored as
   * `POSTGRES_PASSWORD`. Create-only.
   */
  password?: Redacted.Redacted<string>;
  /**
   * Initial database name. Create-only.
   *
   * @default "railway"
   */
  database?: string;
  /**
   * Expose Postgres on a public TCP proxy (`*.proxy.rlwy.net`) for
   * laptop access and deploy-time migrations. In-service connections
   * always use `{name}.railway.internal`.
   *
   * @default true
   */
  public?: boolean;
}

export type Postgres = Resource<
  "Railway.Postgres",
  PostgresProps,
  {
    /** Railway service id for the Postgres container. */
    serviceId: string;
    /** Physical service name. Private hostname is `{name}.railway.internal`. */
    name: string;
    /** Parent Railway project id. */
    projectId: string;
    /** Environment the instance is deployed in. */
    environmentId: string;
    /** Observed `source.image`. */
    image: string | undefined;
    /**
     * Observed image update policy (`source.autoUpdates`), schedule sorted
     * by day and hour. `{}` when Railway has none; `undefined` when the
     * environment config could not be read.
     */
    imageUpdates: ObservedImageUpdates | undefined;
    /** Observed region, if Railway reported one. */
    region: string | undefined;
    /** Volume id holding PGDATA. */
    volumeId: string;
    /** Volume instance id in the target environment. */
    volumeInstanceId: string;
    /** TCP proxy id, when `public` is enabled. */
    tcpProxyId: string | undefined;
    /** Public proxy hostname (`*.proxy.rlwy.net`). */
    tcpProxyDomain: string | undefined;
    /** Public proxy port. Pair with `tcpProxyDomain`. */
    tcpProxyPort: number | undefined;
    /** Superuser name. */
    user: string;
    /** Database name. */
    database: string;
    /**
     * Private Postgres URI (`{name}.railway.internal:5432`). Prefer
     * {@link ConnectPostgres} from a {@link Service}.
     */
    connectionUri: Redacted.Redacted<string>;
    /**
     * Public TCP-proxy URI. Empty when `public` is false. Use this from
     * the laptop / deploy-time migrations.
     */
    publicConnectionUri: Redacted.Redacted<string>;
    /** Latest deployment id, if one exists. */
    deploymentId: string | undefined;
  },
  never,
  Providers,
  PostgresLookup
>;

/**
 * Props for {@link Postgres.lookup}: find a Postgres service this stack
 * doesn't manage by its project, environment and id.
 */
export interface PostgresLookup {
  /** Railway project id. */
  projectId: string;
  /** Railway environment id. */
  environmentId: string;
  /** Railway service id of the Postgres container. */
  serviceId: string;
}

const resolvePostgresProps = (
  props: PostgresProps | Effect.Effect<PostgresProps, never, Providers>,
): Effect.Effect<PostgresProps, never, Providers> =>
  Effect.gen(function* () {
    const resolved = Effect.isEffect(props) ? yield* props : props;
    if (globalThis.__ALCHEMY_RUNTIME__) return resolved;
    const project = Effect.isEffect(resolved.project)
      ? yield* resolved.project as Effect.Effect<Project, never, Providers>
      : resolved.project;
    const environment =
      resolved.environment === undefined
        ? undefined
        : Effect.isEffect(resolved.environment)
          ? yield* resolved.environment as Effect.Effect<PostgresEnvironment, never, Providers>
          : resolved.environment;
    return { ...resolved, project, environment };
  });

const PostgresResource = Resource<Postgres>("Railway.Postgres");

/**
 * A Railway.Postgres is a Postgres-as-a-Service: the official
 * `ghcr.io/railwayapp-templates/postgres-ssl:16` image, a Volume at
 * `/var/lib/postgresql/data`, `POSTGRES_*` / `DATABASE_URL` variables,
 * and an optional TCP proxy for the public URL.
 *
 * Private hostname is `{name}.railway.internal`. From a
 * {@link Service}, yield {@link ConnectPostgres}. From a laptop, use
 * `publicConnectionUri`.
 *
 * @see https://docs.railway.com/databases/build-a-database-service
 *
 * ### Create Postgres
 * Pass a Project. Alchemy generates a unique name, password, volume,
 * and a public TCP proxy.
 *
 * **Example:** Generated name
 * ```typescript
 * const site = yield* Railway.Project("Site");
 * const db = yield* Railway.Postgres("Db", { project: site });
 * ```
 *
 * :::caution[Changing `project` replaces Postgres]
 * A new service + volume are created in the new Project. The old
 * service and volume are deleted. Data is not copied.
 * :::
 *
 * ### Connect from a Service
 * Yield `ConnectPostgres` inside init. Provide
 * {@link ConnectPostgresHttp}. Pass `conn.connectionString` to
 * `Drizzle.Postgres` or `SQL.Postgres`. The binding packs the private
 * URI (`{name}.railway.internal`).
 *
 * **Example:** Bind and query
 * ```typescript
 * import * as Drizzle from "@alchemy.run/drizzle/Postgres";
 * import * as HttpServerResponse from "effect/http/HttpServerResponse";
 *
 * export default class Api extends Railway.Service<Api>()(
 *   "Api",
 *   { project: Site, main: import.meta.url, build: { install: ["pg"] } },
 *   Effect.gen(function* () {
 *     const conn = yield* Railway.ConnectPostgres(Db);
 *     const db = yield* Drizzle.Postgres(conn.connectionString);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const rows = yield* db.execute("select 1 as ok");
 *         return HttpServerResponse.json({ rows });
 *       }),
 *     };
 *   }).pipe(Effect.provide(Railway.ConnectPostgresHttp)),
 * ) {}
 * ```
 *
 * ### Public TCP
 * `public` (default `true`) creates a TCP proxy on 5432.
 * `publicConnectionUri` is `{domain}:{proxyPort}` for laptop access
 * and deploy-time migrations.
 *
 * **Example:** Private only
 * ```typescript
 * const db = yield* Railway.Postgres("Db", {
 *   project: site,
 *   public: false,
 * });
 * ```
 *
 * ### Connection URIs are Redacted
 * `connectionUri` and `publicConnectionUri` are `Redacted<string>`, so
 * state encryption seals them and logs print `<redacted>`. Bound into a
 * host's `env`, they arrive as the plain URI. Anywhere else, unwrap them
 * with `Redacted.value`.
 *
 * **Example:** Bind the URI into env
 * ```typescript
 * const ping = yield* Railway.Function("Ping", {
 *   project: site,
 *   main: "./src/ping.ts",
 *   env: { DATABASE_URL: db.connectionUri }, // a plain string in process.env
 * });
 * ```
 *
 * **Example:** Read the plain URI at deploy time
 * ```typescript
 * import * as Output from "alchemy/Output";
 * import * as Redacted from "effect/Redacted";
 *
 * const url = db.publicConnectionUri.pipe(Output.map(Redacted.value));
 * ```
 *
 * ### Image
 * A new database runs Postgres 16 with SSL. Pass `image` to pin another
 * tag. Without `image`, an existing or adopted database keeps the image it
 * runs: the Postgres 16 default applies only when Alchemy creates the
 * service or its instance, so adopting a `postgres-ssl:18` database never
 * points it at an older server.
 *
 * **Example:** Postgres 17
 * ```typescript
 * const db = yield* Railway.Postgres("Db", {
 *   project: site,
 *   image: "ghcr.io/railwayapp-templates/postgres-ssl:17",
 * });
 * ```
 *
 * `imageUpdates` sets which new versions of the image Railway takes
 * (`source.autoUpdates`): `type` is `disabled`, `patch` or `minor`,
 * `tagMode` is `semver` or `sha`, and `schedule` lists the weekly UTC
 * windows (`day` 0 is Sunday, `endHour` is exclusive) in which Railway may
 * apply an update. Docker Hub and GHCR images only. Omit it to leave the
 * policy as it is.
 *
 * **Example:** Patch updates on Saturday mornings
 * ```typescript
 * const db = yield* Railway.Postgres("Db", {
 *   project: site,
 *   imageUpdates: {
 *     type: "patch",
 *     tagMode: "semver",
 *     schedule: [{ day: 6, startHour: 2, endHour: 6 }],
 *   },
 * });
 * ```
 *
 * ### Module-scope declarations
 * Resource-valued props accept the resource or an Effect producing it.
 *
 * **Example:** Module-scope Postgres
 * ```typescript
 * // src/db.ts
 * import * as Railway from "@alchemy.run/railway";
 *
 * export const Site = Railway.Project("Site");
 * export const Db = Railway.Postgres("Db", { project: Site });
 * ```
 *
 * ### Looking up an existing Postgres service
 * `Postgres.lookup` references a Postgres service Alchemy doesn't manage (created in
 * the Railway dashboard or by another stack). It is read during
 * plan/deploy, never created, updated or deleted.
 *
 * **Example:** Connect to an existing Postgres
 * ```typescript
 * const db = Railway.Postgres.lookup({
 *   projectId: "a1b2c3d4-…",
 *   environmentId: "e5f6a7b8-…",
 *   serviceId: "c9d0e1f2-…",
 * });
 * const url = db.connectionUri;
 * ```
 *
 * @resource
 * @product Postgres
 */
export const Postgres: typeof PostgresResource = Object.assign(
  (id: string, props: PostgresProps | Effect.Effect<PostgresProps, never, Providers>) =>
    PostgresResource(id, resolvePostgresProps(props)),
  PostgresResource,
);

export class PostgresNotCreated extends Data.TaggedError("Railway.PostgresNotCreated")<{
  resourceName: string;
  projectId: string;
}> {}

export class PostgresProjectRequired extends Data.TaggedError("Railway.PostgresProjectRequired")<{
  message: string;
}> {}

export class PostgresDeployFailed extends Data.TaggedError("Railway.PostgresDeployFailed")<{
  serviceId: string;
  status: string;
  deploymentId: string | undefined;
}> {}

export class PostgresVolumeNotCreated extends Data.TaggedError("Railway.PostgresVolumeNotCreated")<{
  resourceName: string;
  serviceId: string;
}> {}

class PostgresPending extends Data.TaggedError("Railway.PostgresPending")<{
  serviceId: string;
  status: string;
}> {}

class PostgresDeployPending extends Data.TaggedError("Railway.PostgresDeployPending")<{
  serviceId: string;
  status: string;
}> {}

class VolumePending extends Data.TaggedError("Railway.PostgresVolumePending")<{
  volumeId: string;
  state: string;
}> {
  override get message() {
    return `Postgres volume ${this.volumeId} is still ${this.state}`;
  }
}

const projectIdOf = (value: unknown): string | undefined => {
  if (value === null || typeof value !== "object") return undefined;
  const rec = value as { projectId?: unknown };
  return typeof rec.projectId === "string" && rec.projectId.length > 0 ? rec.projectId : undefined;
};

const environmentIdOf = (value: unknown): string | undefined => {
  if (value === null || typeof value !== "object") return undefined;
  const rec = value as { environmentId?: unknown };
  return typeof rec.environmentId === "string" && rec.environmentId.length > 0
    ? rec.environmentId
    : undefined;
};

const generatePassword = Effect.sync(() => {
  const bytes = randomBytes(16);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
});

const isGoneService = (service: CloudService | undefined) =>
  service === undefined || service.deletedAt != null;

const isGoneInstance = (instance: ServiceInstanceResponse | undefined) =>
  instance === undefined || instance.deletedAt != null;

const goneVolumeState = (state: VolumeState | null | undefined) =>
  state === "DELETED" || state === "DELETING";

const transientVolumeState = (state: VolumeState | null | undefined) =>
  state === "UPDATING" ||
  state === "MIGRATING" ||
  state === "MIGRATION_PENDING" ||
  state === "RESTORING";

const isGoneVolume = (instance: CloudInstance | undefined) =>
  instance === undefined ||
  instance.deletedAt != null ||
  instance.isPendingDeletion ||
  goneVolumeState(instance.state);

const isGoneProxy = (proxy: CloudProxy | undefined) =>
  proxy === undefined || proxy.deletedAt != null || proxy.syncStatus === "DELETED";

const normalizeDomain = (domain: string) => domain.replace(/\.+$/, "");

const sameImage = (observed: string | null | undefined, desired: string) => {
  if (observed == null || observed.length === 0) return false;
  if (observed === desired) return true;
  if (observed === `${desired}:latest` || desired === `${observed}:latest`) {
    return true;
  }
  return observed.endsWith(`/${desired}`) || observed.endsWith(`/${desired}:latest`);
};

const isPostgresImage = (image: string | null | undefined) =>
  image != null && /postgres/i.test(image);

const deployReady = (status: string | undefined) => status === "SUCCESS";

const deployFailed = (status: string | undefined) =>
  status === "FAILED" || status === "CRASHED" || status === "REMOVED";

const resolveName = (id: string, name: string | undefined, existing?: string) =>
  Effect.gen(function* () {
    if (name !== undefined) return name;
    if (existing !== undefined) return existing;
    return yield* createRailwayName(id);
  });

const encodePart = (value: string) => encodeURIComponent(value);

export const privateConnectionUri = (input: {
  user: string;
  password: string;
  name: string;
  database: string;
}): string =>
  `postgresql://${encodePart(input.user)}:${encodePart(input.password)}@${input.name}.railway.internal:${POSTGRES_PORT}/${encodePart(input.database)}?sslmode=no-verify`;

export const publicConnectionUri = (input: {
  user: string;
  password: string;
  domain: string;
  port: number;
  database: string;
}): string =>
  `postgresql://${encodePart(input.user)}:${encodePart(input.password)}@${input.domain}:${input.port}/${encodePart(input.database)}?sslmode=no-verify`;

const desiredVariables = (input: {
  user: string;
  password: string;
  database: string;
}): Record<string, string> => ({
  POSTGRES_USER: input.user,
  POSTGRES_PASSWORD: input.password,
  POSTGRES_DB: input.database,
  PGDATA: POSTGRES_PGDATA,
  PGUSER: "${{POSTGRES_USER}}",
  PGPASSWORD: "${{POSTGRES_PASSWORD}}",
  PGDATABASE: "${{POSTGRES_DB}}",
  PGHOST: "${{RAILWAY_PRIVATE_DOMAIN}}",
  PGPORT: String(POSTGRES_PORT),
  [DATABASE_URL_SECRET]:
    "postgresql://${{POSTGRES_USER}}:${{POSTGRES_PASSWORD}}@${{RAILWAY_PRIVATE_DOMAIN}}:5432/${{POSTGRES_DB}}",
  [DATABASE_PUBLIC_URL_SECRET]:
    "postgresql://${{POSTGRES_USER}}:${{POSTGRES_PASSWORD}}@${{RAILWAY_TCP_PROXY_DOMAIN}}:${{RAILWAY_TCP_PROXY_PORT}}/${{POSTGRES_DB}}",
});

const toAttrs = (input: {
  service: CloudService;
  region: string | undefined;
  instance: AttributeInstance | undefined;
  volume: CloudInstance | undefined;
  proxy: CloudProxy | undefined;
  projectId: string;
  environmentId: string;
  user: string;
  password: string;
  database: string;
  imageUpdates?: ObservedImageUpdates | undefined;
}): Postgres["Attributes"] => {
  const name = input.service.name;
  const domain = input.proxy !== undefined ? normalizeDomain(input.proxy.domain) : undefined;
  const proxyPort = input.proxy?.proxyPort;
  return {
    serviceId: input.service.id,
    name,
    projectId: input.projectId,
    environmentId: input.environmentId,
    image: input.instance?.source?.image ?? undefined,
    imageUpdates: input.imageUpdates,
    region: input.region,
    volumeId: input.volume?.volumeId || input.volume?.volume.id || "",
    volumeInstanceId: input.volume?.id ?? "",
    tcpProxyId: input.proxy?.id,
    tcpProxyDomain: domain,
    tcpProxyPort: proxyPort,
    user: input.user,
    database: input.database,
    connectionUri: Redacted.make(
      input.password.length > 0
        ? privateConnectionUri({
            user: input.user,
            password: input.password,
            name,
            database: input.database,
          })
        : "",
    ),
    publicConnectionUri: Redacted.make(
      input.password.length > 0 &&
        domain !== undefined &&
        domain.length > 0 &&
        proxyPort !== undefined
        ? publicConnectionUri({
            user: input.user,
            password: input.password,
            domain,
            port: proxyPort,
            database: input.database,
          })
        : "",
    ),
    deploymentId: input.instance?.latestDeployment?.id,
  };
};

const readService = Query.fn((id: string) => serviceFields(Railway.service({ id })));

const readInstance = Query.fn((environmentId: string, serviceId: string) =>
  instanceFields(Railway.serviceInstance({ environmentId, serviceId })),
);

const readVolumeInstance = Query.fn((id: string) => volumeFields(Railway.volumeInstance({ id })));

const readProxies = Query.fn((environmentId: string, serviceId: string) =>
  Railway.tcpProxies({ environmentId, serviceId }).pipe(Query.map(proxyFields)),
);

const tcpProxyDelete = Query.fn((id: string) => Railway.tcpProxyDelete({ id }));

const readVariables = Query.fn((projectId: string, environmentId: string, serviceId: string) =>
  Railway.variables({ projectId, environmentId, serviceId, unrendered: true }),
);

const variableUpsert = Query.fn((input: VariableUpsertInput) => Railway.variableUpsert({ input }));

const volumeUpdateName = Query.fn((volumeId: string, name: string) => ({
  id: Railway.volumeUpdate({ volumeId, input: { name } }).id,
}));

const serviceCreate = Query.fn((input: ServiceCreateInput) =>
  serviceFields(Railway.serviceCreate({ input })),
);

const serviceUpdateName = Query.fn((id: string, name: string) =>
  serviceFields(Railway.serviceUpdate({ id, input: { name } })),
);

const serviceInstanceUpdate = Query.fn(
  (environmentId: string, serviceId: string, input: ServiceInstanceUpdateInput) =>
    Railway.serviceInstanceUpdate({ environmentId, serviceId, input }),
);

const createVolume = Query.fn((input: VolumeCreateInput) => {
  const volume = Railway.volumeCreate({ input });
  return { id: volume.id, name: volume.name };
});
const volumeCreate = (input: VolumeCreateInput) => waitOutVolumeCreateThrottle(createVolume(input));

const volumeInstanceUpdate = Query.fn(
  (volumeId: string, environmentId: string, input: VolumeInstanceUpdateInput) =>
    Railway.volumeInstanceUpdate({ volumeId, environmentId, input }),
);

const tcpProxyCreate = Query.fn((input: TCPProxyCreateInput) =>
  proxyFields(Railway.tcpProxyCreate({ input })),
);

const serviceInstanceDeploy = Query.fn((environmentId: string, serviceId: string) =>
  Railway.serviceInstanceDeployV2({ environmentId, serviceId }),
);

const deploymentCancel = Query.fn((id: string) => Railway.deploymentCancel({ id }));

// Railway keeps one service per project with an instance per environment.
// Scoping by `environmentId` removes only that instance; Railway drops the
// service once no instances remain. Omitting it deletes every environment.
const serviceDelete = Query.fn((id: string, environmentId: string | undefined) =>
  Railway.serviceDelete({ id, environmentId }),
);

const volumeDelete = Query.fn((volumeId: string) => Railway.volumeDelete({ volumeId }));

const liveEnvironmentIds = (projectId: string) =>
  Query.items(
    Railway.environments({ projectId, first: 50 }).pipe(
      Query.map((env) => ({ id: env.id, deletedAt: env.deletedAt })),
    ),
  );

const getById = (serviceId: string) =>
  readService(serviceId).pipe(
    Effect.map((service) => (isGoneService(service) ? undefined : service)),
    Effect.catchTag("RailwayNotFound", () => Effect.undefined),
  );

const getInstance = (environmentId: string, serviceId: string) =>
  readInstance(environmentId, serviceId).pipe(
    Effect.map((instance) => (isGoneInstance(instance) ? undefined : instance)),
    Effect.catchTag("RailwayNotFound", () => Effect.undefined),
  );

const listProjectServices = (projectId: string) =>
  projectServices(projectId, serviceFields).pipe(
    Effect.map((services) => services.filter((node) => !isGoneService(node))),
    Effect.catchTag("RailwayNotFound", () => Effect.succeed([] as CloudService[])),
  );

const findByName = (projectId: string, name: string) =>
  listProjectServices(projectId).pipe(
    Effect.map((services) => services.find((service) => service.name === name)),
  );

const getVolumeByInstanceId = (volumeInstanceId: string) =>
  readVolumeInstance(volumeInstanceId).pipe(
    Effect.map((instance) => (isGoneVolume(instance) ? undefined : instance)),
    Effect.catchTag("RailwayNotFound", () => Effect.undefined),
  );

const listVolumeInstances = (environmentId: string, projectId: string) =>
  environmentVolumes(environmentId, projectId, volumeFields).pipe(
    Effect.map((instances) => instances.filter((node) => !isGoneVolume(node))),
    Effect.catchTag("RailwayNotFound", () => Effect.succeed([] as CloudInstance[])),
  );

const findVolume = (
  environmentId: string,
  projectId: string,
  match: (instance: CloudInstance) => boolean,
) =>
  listVolumeInstances(environmentId, projectId).pipe(
    Effect.map((instances) => instances.find(match)),
  );

const listProxies = (environmentId: string, serviceId: string) =>
  readProxies(environmentId, serviceId).pipe(
    Effect.map((items) => items.filter((proxy) => !isGoneProxy(proxy))),
    Effect.catchTag("RailwayNotFound", () => Effect.succeed([] as CloudProxy[])),
  );

const findProxy = (environmentId: string, serviceId: string, applicationPort: number) =>
  listProxies(environmentId, serviceId).pipe(
    Effect.map((items) => items.find((proxy) => proxy.applicationPort === applicationPort)),
  );

/**
 * Delete a TCP proxy, riding out Railway's per-environment mutation lock: a
 * delete racing an in-flight deploy fails with "Cannot delete TCP proxy: an
 * operation is already in progress". Already-gone proxies are a no-op.
 */
const deleteProxy = (id: string) =>
  tcpProxyDelete(id).pipe(
    Effect.retry({
      while: (e) => e._tag === "RailwayOperationInProgress",
      schedule: Schedule.spaced("3 seconds"),
      times: 10,
    }),
    Effect.catchTag("RailwayNotFound", () => Effect.void),
    Effect.asVoid,
  );

const asVariableMap = (variables: unknown): Record<string, string> => {
  // distilled marks the variables map sensitive, so it arrives as Redacted.
  const value = reveal(variables);
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }
  const out: Record<string, string> = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === "string") {
      out[key] = item;
    }
  }
  return out;
};

const listVariableMap = (projectId: string, environmentId: string, serviceId: string) =>
  readVariables(projectId, environmentId, serviceId).pipe(
    Effect.map(asVariableMap),
    Effect.catchTag("RailwayNotFound", () => Effect.succeed({} as Record<string, string>)),
  );

const upsertVariable = (input: {
  projectId: string;
  environmentId: string;
  serviceId: string;
  name: string;
  value: string;
}) =>
  variableUpsert({
    projectId: input.projectId,
    environmentId: input.environmentId,
    serviceId: input.serviceId,
    name: input.name,
    value: Redacted.make(input.value),
    skipDeploys: true,
  });

const syncEnv = Effect.fn(function* (input: {
  projectId: string;
  environmentId: string;
  serviceId: string;
  desired: Record<string, string>;
}) {
  const observed = yield* listVariableMap(input.projectId, input.environmentId, input.serviceId);
  let changed = false;
  for (const [name, value] of Object.entries(input.desired)) {
    if (observed[name] !== value) {
      yield* upsertVariable({
        projectId: input.projectId,
        environmentId: input.environmentId,
        serviceId: input.serviceId,
        name,
        value,
      });
      changed = true;
    }
  }
  return changed;
});

const waitForInstance = (environmentId: string, serviceId: string) =>
  getInstance(environmentId, serviceId).pipe(
    Effect.flatMap((instance) => {
      if (instance === undefined) {
        return Effect.fail(new PostgresPending({ serviceId, status: "creating" }));
      }
      return Effect.succeed(instance);
    }),
    Effect.retry({
      while: (e) => e._tag === "Railway.PostgresPending",
      // serviceCreate fans the instance out to each environment
      // asynchronously; wait a bounded interval for it to appear.
      times: 10,
      schedule: Schedule.spaced("2 seconds"),
    }),
    Effect.catchTag("Railway.PostgresPending", () => getInstance(environmentId, serviceId)),
  );

/**
 * Wait for the instance {@link addServiceInstance} added. A new environment
 * gets many at once, so this waits longer than for a created service's, and
 * fails rather than continue without one.
 */
const waitForAddedInstance = (environmentId: string, serviceId: string) =>
  getInstance(environmentId, serviceId).pipe(
    Effect.flatMap((instance) =>
      instance === undefined
        ? Effect.fail(new PostgresPending({ serviceId, status: "creating" }))
        : Effect.succeed(instance),
    ),
    Effect.retry({
      while: (e) => e._tag === "Railway.PostgresPending",
      times: 40,
      schedule: Schedule.spaced("2 seconds"),
    }),
  );

const waitForDeployment = (environmentId: string, serviceId: string) =>
  getInstance(environmentId, serviceId).pipe(
    Effect.flatMap((instance) => {
      const latest = instance?.latestDeployment;
      const status = latest?.status;
      if (instance !== undefined && deployReady(status)) {
        return Effect.succeed(instance);
      }
      return Effect.fail(new PostgresDeployPending({ serviceId, status: status ?? "pending" }));
    }),
    Effect.retry({
      while: (e) => e._tag === "Railway.PostgresDeployPending",
      times: 10,
      schedule: Schedule.spaced("5 seconds"),
    }),
    Effect.catchTag("Railway.PostgresDeployPending", () => getInstance(environmentId, serviceId)),
  );

const waitForVolume = (
  environmentId: string,
  projectId: string,
  volumeId: string,
  volumeInstanceId?: string,
) => {
  const observe =
    volumeInstanceId !== undefined && volumeInstanceId.length > 0
      ? getVolumeByInstanceId(volumeInstanceId)
      : findVolume(environmentId, projectId, (instance) => instance.volumeId === volumeId);
  return observe.pipe(
    Effect.flatMap((instance) => {
      if (instance === undefined || transientVolumeState(instance.state)) {
        return Effect.fail(new VolumePending({ volumeId, state: instance?.state ?? "creating" }));
      }
      return Effect.succeed(instance);
    }),
    Effect.retry({
      while: (e) => e._tag === "Railway.PostgresVolumePending",
      times: 18,
      // Volume attachment lags creation in a new environment.
      // Keep the wait bounded and retain the volume ID/state on exhaustion.
      schedule: Schedule.spaced("5 seconds"),
    }),
  );
};

const stampVolumeName = (volumeId: string, name: string) => volumeUpdateName(volumeId, name);

/**
 * Observe a Postgres from its last known attributes or its props. `lookup`
 * passes the ids it was given as a partial `output`, as a refresh would.
 */
const readPostgresAttributes = Effect.fn(function* ({
  id,
  olds,
  output,
}: {
  id: string;
  olds?: PostgresProps;
  output?: Partial<Postgres["Attributes"]>;
}) {
  const projectId =
    output?.projectId ?? (olds !== undefined ? projectIdOf(olds.project) : undefined);
  const environmentId =
    output?.environmentId ??
    (olds !== undefined
      ? (environmentIdOf(olds.environment) ?? environmentIdOf(olds.project))
      : undefined);
  const name = yield* resolveName(id, olds?.name, output?.name);
  const byId =
    output?.serviceId !== undefined && output.serviceId.length > 0
      ? yield* getById(output.serviceId)
      : undefined;
  const found = byId ?? (projectId !== undefined ? yield* findByName(projectId, name) : undefined);
  if (found === undefined) return undefined;
  const resolvedProjectId = projectIdOf(found) ?? projectId ?? "";
  const resolvedEnvId =
    environmentId ?? environmentIdOf(olds?.project) ?? output?.environmentId ?? "";
  const instance =
    resolvedEnvId.length > 0 ? yield* getInstance(resolvedEnvId, found.id) : undefined;
  const volume =
    output?.volumeInstanceId !== undefined && output.volumeInstanceId.length > 0
      ? yield* getVolumeByInstanceId(output.volumeInstanceId)
      : resolvedEnvId.length > 0 && resolvedProjectId.length > 0
        ? yield* findVolume(
            resolvedEnvId,
            resolvedProjectId,
            (row) =>
              (row.serviceId ?? undefined) === found.id ||
              (output?.volumeId !== undefined && row.volumeId === output.volumeId),
          )
        : undefined;
  const proxy =
    resolvedEnvId.length > 0 ? yield* findProxy(resolvedEnvId, found.id, POSTGRES_PORT) : undefined;
  const vars =
    resolvedProjectId.length > 0 && resolvedEnvId.length > 0
      ? yield* listVariableMap(resolvedProjectId, resolvedEnvId, found.id)
      : {};
  const imageUpdates = yield* readServiceImageUpdates({
    environmentId: resolvedEnvId,
    projectId: resolvedProjectId,
    serviceId: found.id,
  });
  const region = yield* readServiceRegion({
    environmentId: resolvedEnvId,
    projectId: resolvedProjectId,
    serviceId: found.id,
    legacy: instance?.region,
  });
  const attrs = toAttrs({
    service: found,
    instance,
    region,
    volume,
    proxy,
    projectId: resolvedProjectId,
    environmentId: resolvedEnvId,
    user: vars.POSTGRES_USER ?? output?.user ?? DEFAULT_POSTGRES_USER,
    password: vars.POSTGRES_PASSWORD ?? "",
    database: vars.POSTGRES_DB ?? output?.database ?? DEFAULT_POSTGRES_DATABASE,
    imageUpdates,
  });
  if (output !== undefined) return attrs;
  return matchesAlchemyPhysicalName(found.name) ? attrs : Unowned(attrs);
});

export const PostgresProvider = () =>
  Provider.succeed(Postgres, {
    stables: ["serviceId", "projectId", "environmentId", "volumeId"],
    nuke: { dependsOn: ["Railway.Project"] },

    diff: Effect.fn(function* ({ news, output }) {
      if (news === undefined || !isResolved(news)) return undefined;
      if (output === undefined) return undefined;
      const nextProject = projectIdOf(news.project);
      const projectChanged = nextProject !== undefined && nextProject !== output.projectId;
      const nextEnv = environmentIdOf(news.environment);
      const environmentChanged = nextEnv !== undefined && nextEnv !== output.environmentId;
      // Railway reports no region for some instances; an unobserved region
      // is not a change, or every deploy would replace the database.
      const regionChanged =
        news.region !== undefined && output.region !== undefined && news.region !== output.region;
      if (projectChanged || environmentChanged || regionChanged) {
        return { action: "replace" as const };
      }
      // State written before the URIs were Redacted holds them as plain
      // strings, password included. Re-observe so they are stored Redacted.
      if (
        !Redacted.isRedacted(output.connectionUri) ||
        !Redacted.isRedacted(output.publicConnectionUri)
      ) {
        return { action: "update" as const };
      }
      return undefined;
    }),

    lookup: ({ projectId, environmentId, serviceId }) =>
      // The ids find it; an empty name only stops `read` deriving a physical
      // name, which needs a deploy's resource context. Railway answers an id
      // it doesn't know with Not Authorized, so that is a miss too.
      readPostgresAttributes({
        id: serviceId,
        output: { projectId, environmentId, serviceId, name: "" },
      }).pipe(
        Effect.map((attrs) => (attrs === undefined ? undefined : stripUnowned(attrs))),
        Effect.catchTag("RailwayForbidden", () => Effect.undefined),
      ),

    read: readPostgresAttributes,

    list: Effect.fn(function* () {
      const projects = yield* ownedProjects();
      const rows = yield* Effect.forEach(projects, (project) =>
        Effect.gen(function* () {
          const services = new Map(
            (yield* listProjectServices(project.projectId))
              .filter((service) => matchesAlchemyPhysicalName(service.name))
              .map((service) => [service.id, service]),
          );
          if (services.size === 0) return [];
          const envIds = yield* liveEnvironmentIds(project.projectId).pipe(
            Stream.filter((env) => env.deletedAt == null),
            Stream.map((env) => env.id),
            Stream.runCollect,
            Effect.catchTag("RailwayNotFound", () => Effect.succeed([])),
          );
          const items = yield* Effect.forEach(envIds, (environmentId) =>
            Effect.gen(function* () {
              const instances = (yield* environmentServiceInstances(
                environmentId,
                project.projectId,
                (instance) => ({
                  ...attributeInstanceFields(instance),
                  serviceId: instance.serviceId,
                  deletedAt: instance.deletedAt,
                }),
              )).filter(
                (instance) =>
                  instance.deletedAt == null &&
                  services.has(instance.serviceId) &&
                  isPostgresImage(instance.source?.image),
              );
              if (instances.length === 0) return [];
              const volumes = yield* listVolumeInstances(environmentId, project.projectId);
              return instances.flatMap((instance) => {
                const service = services.get(instance.serviceId);
                return service === undefined
                  ? []
                  : [
                      toAttrs({
                        service,
                        instance,
                        region: instance.region ?? undefined,
                        projectId: project.projectId,
                        environmentId,
                        volume: volumes.find((row) => row.serviceId === service.id),
                        proxy: undefined,
                        user: DEFAULT_POSTGRES_USER,
                        password: "",
                        database: DEFAULT_POSTGRES_DATABASE,
                      }),
                    ];
              });
            }),
          );
          return items.flat();
        }),
      );
      return rows.flat();
    }),

    reconcile: Effect.fn(function* ({ id, news, output }) {
      const props = news ?? ({} as PostgresProps);
      const projectId = projectIdOf(props.project) ?? output?.projectId;
      if (projectId === undefined) {
        return yield* new PostgresProjectRequired({
          message: "Postgres requires a resolved Railway.Project",
        });
      }
      const environmentId =
        environmentIdOf(props.environment) ??
        environmentIdOf(props.project) ??
        output?.environmentId;
      if (environmentId === undefined) {
        return yield* new PostgresProjectRequired({
          message:
            "Postgres requires a Railway environment (pass environment or a Project with environmentId)",
        });
      }
      const name = yield* resolveName(id, props.name, output?.name);
      if (props.imageUpdates !== undefined) {
        yield* validateImageUpdates(props.imageUpdates);
      }
      const createImage = props.image ?? DEFAULT_POSTGRES_IMAGE;
      const wantPublic = props.public !== false;
      const volumeName = yield* createRailwayName(`${id}-pgdata`);

      let current: CloudService | undefined =
        output?.serviceId !== undefined && output.serviceId.length > 0
          ? yield* getById(output.serviceId)
          : undefined;
      if (current === undefined) {
        current = yield* findByName(projectId, name);
      }

      const existingVars =
        current !== undefined ? yield* listVariableMap(projectId, environmentId, current.id) : {};
      const user = existingVars.POSTGRES_USER ?? props.user ?? DEFAULT_POSTGRES_USER;
      const database = existingVars.POSTGRES_DB ?? props.database ?? DEFAULT_POSTGRES_DATABASE;
      const password =
        existingVars.POSTGRES_PASSWORD ??
        (props.password !== undefined ? Redacted.value(props.password) : undefined) ??
        (yield* generatePassword);
      const variables = desiredVariables({ user, password, database });

      const existed = current !== undefined;

      if (current === undefined) {
        const created = yield* serviceCreate({
          projectId,
          environmentId,
          name,
          source: { image: createImage },
          variables: Redacted.make(variables),
        }).pipe(Effect.catchTag("RailwayValidationError", () => Effect.undefined));
        current = created ?? (yield* findByName(projectId, name));
      }

      if (current === undefined || isGoneService(current)) {
        return yield* new PostgresNotCreated({ resourceName: name, projectId });
      }

      if (current.name !== name) {
        current = yield* serviceUpdateName(current.id, name);
      }

      // Railway doesn't fan an existing service out to other environments: a
      // database another environment created has no instance in this one.
      const added = existed && (yield* getInstance(environmentId, current.id)) === undefined;
      if (added) yield* addServiceInstance(environmentId, current.id, createImage);
      let instance = added
        ? yield* waitForAddedInstance(environmentId, current.id)
        : yield* waitForInstance(environmentId, current.id);
      let needsDeploy = false;

      // Only apply DEFAULT_POSTGRES_IMAGE when creating or when the instance
      // has no image yet — adopting an existing Postgres (e.g. postgres-ssl:18)
      // without `image` must keep its current version rather than downgrade.
      const observedImage = instance?.source?.image ?? undefined;
      const desiredImage =
        props.image ??
        (observedImage === undefined || observedImage.length === 0
          ? DEFAULT_POSTGRES_IMAGE
          : undefined);
      const imageChanged = desiredImage !== undefined && !sameImage(observedImage, desiredImage);
      const sleepOn = instance?.sleepApplication !== false;
      if (imageChanged || sleepOn) {
        yield* withEnvironmentConfigLock(
          environmentId,
          serviceInstanceUpdate(environmentId, current.id, {
            ...(imageChanged ? { source: { image: desiredImage } } : {}),
            ...(sleepOn ? { sleepApplication: false } : {}),
          }),
        );
        needsDeploy = true;
        instance = (yield* getInstance(environmentId, current.id)) ?? instance;
      }

      // Placement lives in `deploy.multiRegionConfig`; `ServiceInstance.region`
      // is often null, so it can't be written or compared directly.
      const region = yield* syncServiceRegion({
        environmentId,
        projectId,
        serviceId: current.id,
        region: props.region,
        legacy: instance?.region,
      });

      const envChanged = yield* syncEnv({
        projectId,
        environmentId,
        serviceId: current.id,
        desired: variables,
      });
      if (envChanged) needsDeploy = true;

      let volumeCreated = false;
      let volume: CloudInstance | undefined =
        output?.volumeInstanceId !== undefined && output.volumeInstanceId.length > 0
          ? yield* getVolumeByInstanceId(output.volumeInstanceId)
          : undefined;
      if (volume === undefined && output?.volumeId !== undefined) {
        volume = yield* findVolume(
          environmentId,
          projectId,
          (row) => row.volumeId === output.volumeId,
        );
      }
      if (volume === undefined) {
        // An earlier, interrupted run's volume can be listed only a while after
        // it was created: when the service already had its instance here, wait
        // for it rather than create a second one.
        const mayBeUnlisted = existed && !added;
        volume = yield* findVolume(
          environmentId,
          projectId,
          (row) => (row.serviceId ?? undefined) === current!.id || row.volume.name === volumeName,
        ).pipe(
          Effect.repeat({
            until: (found) => found !== undefined || !mayBeUnlisted,
            times: 6,
            schedule: Schedule.spaced("5 seconds"),
          }),
        );
      }
      if (volume === undefined) {
        // Only a volume Alchemy creates gets the generated name; an adopted
        // or pre-existing volume keeps its own.
        const created = yield* volumeCreate({
          projectId,
          environmentId,
          mountPath: POSTGRES_MOUNT_PATH,
          serviceId: current.id,
          ...(props.region !== undefined ? { region: props.region } : {}),
        });
        if (created.name !== volumeName) {
          yield* stampVolumeName(created.id, volumeName);
        }
        volume = yield* waitForVolume(environmentId, projectId, created.id);
        volumeCreated = true;
        // Railway deploys the service itself for the volume, with every change
        // made so far.
        needsDeploy = false;
      }
      if (volume === undefined || isGoneVolume(volume)) {
        return yield* new PostgresVolumeNotCreated({
          resourceName: volumeName,
          serviceId: current.id,
        });
      }
      const observedMount = volume.mountPath;
      const observedServiceId = volume.serviceId ?? undefined;
      const mountChanged = observedMount !== POSTGRES_MOUNT_PATH;
      const attached = observedServiceId === current.id;
      if (mountChanged || !attached) {
        yield* volumeInstanceUpdate(volume.volumeId, environmentId, {
          ...(mountChanged ? { mountPath: POSTGRES_MOUNT_PATH } : {}),
          ...(!attached ? { serviceId: current.id } : {}),
        });
        volume = (yield* waitForVolume(environmentId, projectId, volume.volumeId)) ?? volume;
        needsDeploy = true;
      }

      let proxy = yield* findProxy(environmentId, current.id, POSTGRES_PORT);
      if (wantPublic && proxy === undefined) {
        const created = yield* tcpProxyCreate({
          applicationPort: POSTGRES_PORT,
          environmentId,
          serviceId: current.id,
        }).pipe(Effect.catchTag("RailwayValidationError", () => Effect.undefined));
        proxy =
          created !== undefined && !isGoneProxy(created)
            ? created
            : yield* findProxy(environmentId, current.id, POSTGRES_PORT);
      }
      if (!wantPublic && proxy !== undefined) {
        yield* deleteProxy(proxy.id);
        proxy = undefined;
      }

      if (props.imageUpdates !== undefined) {
        yield* syncServiceImageUpdates({
          projectId,
          environmentId,
          serviceId: current.id,
          desired: props.imageUpdates,
        });
      }

      const deploy = serviceInstanceDeploy(environmentId, current.id).pipe(
        Effect.catchTag("RailwayValidationError", () => Effect.void),
      );
      const databaseVolume = {
        projectId,
        environmentId,
        serviceId: current.id,
        volumeInstanceId: volume.id,
      };
      // An interrupted run can leave the first deployment unfinished, so an
      // existing volume is checked too.
      let initialized =
        !volumeCreated &&
        (deployReady(instance?.latestDeployment?.status) ||
          !(yield* awaitsFirstDeployment(databaseVolume)));
      if (!initialized) {
        yield* waitForFirstDeployment(databaseVolume, deploy);
        instance = (yield* getInstance(environmentId, current.id)) ?? instance;
        initialized = deployReady(instance?.latestDeployment?.status);
      }
      if (initialized) {
        if (needsDeploy || instance?.latestDeployment == null) yield* deploy;
        instance = (yield* waitForDeployment(environmentId, current.id)) ?? instance;
      }
      let finalStatus = instance?.latestDeployment?.status;
      // A deployment can wedge in DEPLOYING and never reach SUCCESS — the
      // container may serve, but Railway keeps its per-environment operation
      // lock and the TCP proxy's routing is not committed. Converge: cancel
      // the wedged deployment, redeploy once, and insist on SUCCESS. A
      // volume's first deployment is never cancelled (`waitForFirstDeployment`).
      if (initialized && !deployFailed(finalStatus) && !deployReady(finalStatus)) {
        const wedged = instance?.latestDeployment?.id;
        if (wedged != null && wedged.length > 0) {
          yield* deploymentCancel(wedged).pipe(
            Effect.catchTag("RailwayNotFound", () => Effect.void),
          );
        }
        yield* deploy;
        instance = (yield* waitForDeployment(environmentId, current.id)) ?? instance;
        finalStatus = instance?.latestDeployment?.status;
      }
      if (deployFailed(finalStatus) || !deployReady(finalStatus)) {
        return yield* new PostgresDeployFailed({
          serviceId: current.id,
          status: finalStatus ?? "failed",
          deploymentId: instance?.latestDeployment?.id,
        });
      }

      const imageUpdates = yield* readServiceImageUpdates({
        environmentId,
        projectId,
        serviceId: current.id,
      });

      return toAttrs({
        service: current,
        instance,
        region,
        volume,
        proxy,
        projectId,
        environmentId,
        user,
        password,
        database,
        imageUpdates,
      });
    }),

    delete: Effect.fn(function* ({ output }) {
      const serviceId = output.serviceId;
      const environmentId = output.environmentId;
      // Cancel a still-running deployment first: it holds Railway's
      // per-environment operation lock ("Cannot delete TCP proxy: an
      // operation is already in progress") and can stall the service
      // teardown indefinitely. A finished deployment makes this a no-op.
      if (environmentId.length > 0 && serviceId.length > 0) {
        const instance = yield* getInstance(environmentId, serviceId);
        const latest = instance?.latestDeployment;
        if (
          latest?.id != null &&
          latest.id.length > 0 &&
          !deployReady(latest.status) &&
          !deployFailed(latest.status)
        ) {
          yield* deploymentCancel(latest.id).pipe(
            Effect.catchTag("RailwayNotFound", () => Effect.void),
          );
        }
      }
      // Delete the SERVICE next — its teardown cascades onto the proxies.
      // Another environment may share it (see addServiceInstance), so delete
      // only this environment's instance; Railway drops the service with its
      // last instance.
      const scoped = environmentId.length > 0;
      if (serviceId.length > 0) {
        yield* serviceDelete(serviceId, scoped ? environmentId : undefined).pipe(
          Effect.catchTag("RailwayNotFound", () => Effect.void),
        );
        yield* waitUntilDeleted(
          "Service",
          serviceId,
          scoped
            ? getInstance(environmentId, serviceId).pipe(
                Effect.map((instance) => instance === undefined),
              )
            : getById(serviceId).pipe(Effect.map((service) => service === undefined)),
        );
      }
      // The volume is shared too: delete it only once no environment uses it.
      const shared =
        scoped &&
        serviceId.length > 0 &&
        (yield* sharedWithOtherEnvironments(serviceId, environmentId));
      // Proxies usually disappear with the service; wait for the cascade
      // instead of fighting the teardown's lock, then force-delete any
      // survivor (which no-ops on NotFound).
      if (environmentId.length > 0 && serviceId.length > 0) {
        const leftover = yield* listProxies(environmentId, serviceId).pipe(
          Effect.repeat({
            schedule: Schedule.spaced("3 seconds"),
            until: (rows) => rows.length === 0,
            times: 10,
          }),
        );
        yield* Effect.forEach(leftover, (proxy) => deleteProxy(proxy.id), { concurrency: 4 });
        yield* waitUntilDeleted(
          "TcpProxy",
          serviceId,
          listProxies(environmentId, serviceId).pipe(Effect.map((proxies) => proxies.length === 0)),
        );
      } else if (output.tcpProxyId !== undefined && output.tcpProxyId.length > 0) {
        yield* deleteProxy(output.tcpProxyId);
      }
      if (output.volumeId.length > 0 && !shared) {
        yield* volumeDelete(output.volumeId).pipe(
          Effect.catchTag("RailwayNotFound", () => Effect.void),
        );
        const check =
          output.volumeInstanceId.length > 0
            ? getVolumeByInstanceId(output.volumeInstanceId).pipe(
                Effect.map((instance) => instance === undefined),
              )
            : Effect.succeed(true);
        yield* waitUntilDeleted("Volume", output.volumeId, check);
      }
    }),

    logs: ({ output, options }) => serviceLogs(output, options),
    tail: ({ output }) => serviceTail(output),
  });
