import type { RestartPolicyType } from "@distilled.cloud/railway";
import type { HttpEffect } from "alchemy/Http";
import { Platform, type Main, type MainRpc, type PlatformProps } from "alchemy/Platform";
import type { Resource } from "alchemy/Resource";
import type { ServerHost } from "alchemy/Runtime/ServerHost";
import * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";
import {
  createRailwayHostRuntimeContext,
  type ExtraFile,
  type RailwayBuildOptions,
  type RailwayHostRuntimeContext,
} from "./hosted.ts";
import type { ServiceBinding } from "./MountVolume.ts";
import type { Project } from "./Project.ts";
import type { Providers } from "./Providers.ts";
import { serveRailwayRpc } from "./rpc-server.ts";
import { mintRpcToken } from "./rpc-token.ts";
import type { ServiceBuilder } from "./ServiceBuilder.ts";
import type { ImageUpdates, ObservedImageUpdates } from "./ServiceImageUpdates.ts";
import type { ServiceLimits } from "./ServiceLimits.ts";

/**
 * A resource-valued prop: the resource itself, or an Effect that produces
 * it (so `yield* Project(...)` and `Project(...)` both type-check).
 */
type Ref<T> = T | Effect.Effect<T, never, Providers>;

export type { ExtraFile, RailwayBuildOptions, ServiceBuilder, ServiceLimits };
export type {
  ImageUpdates,
  ImageUpdateTagMode,
  ImageUpdateType,
  ImageUpdateWindow,
} from "./ServiceImageUpdates.ts";

/**
 * Environment identity a Service is deployed into. Accepts a
 * `Railway.Project` (its primary environment), a `Railway.Environment`,
 * or an `{ environmentId }` stub.
 */
export type ServiceEnvironment = {
  readonly environmentId: string;
};

export interface ServiceProps extends PlatformProps {
  /**
   * Provision the service for uploads by a separate release pipeline.
   * Alchemy manages instance settings but never uploads or starts a deployment.
   * Mutually exclusive with `main`, `context`, `image` and `repo`.
   * Disconnect an existing image or repository before enabling this option.
   */
  externalDeploy?: boolean;
  /**
   * Parent Railway Project. Accepts a `Railway.Project` or an Effect
   * that produces one. Changing the Project replaces the Service.
   */
  project: Ref<Project>;
  /**
   * Environment to deploy the service instance into. Accepts a
   * `Railway.Project` (primary environment), a `Railway.Environment`, or
   * `{ environmentId }`. Defaults to the project's primary environment.
   * Changing it replaces the Service.
   */
  environment?: Ref<ServiceEnvironment>;
  /**
   * Module entrypoint bundled with rolldown and packed into a generated
   * Dockerfile. Railway builds that Dockerfile (`railway up`). Typically
   * `import.meta.url`. Mutually exclusive with the public-image path
   * (`image` without `main`). A content-hash change updates in place.
   */
  main?: string;
  /**
   * Local Docker context uploaded with Railway `up`. Paths are relative to the
   * initial working directory. Limited to a 32 MiB archive, 10,000 entries,
   * ASCII paths, and no symlinks; Docker ignore files apply. BuildKit cache
   * mounts (`RUN --mount=type=cache,...`) get the `s/<service id>-` id prefix
   * Railway requires in the uploaded Dockerfile, so write them as you would
   * for any other builder.
   */
  context?: string;
  /**
   * Docker image Railway should run.
   *
   * When `main` is omitted this is `source.image` (e.g.
   * `hashicorp/http-echo`). When `main` is set this is the generated
   * Dockerfile's `FROM` (default `node:26-slim`).
   */
  image?: string;
  /**
   * Region the service runs in (`us-west2`, `europe-west4-drams3a`, …).
   * Railway places replicas with `deploy.multiRegionConfig`. Omit this
   * and the current placement is left alone (the workspace default on
   * first create). Updating it moves the replicas in place and keeps
   * the current replica count.
   */
  region?: string;
  /**
   * Number of replicas Railway runs in {@link region} (or in the region
   * the service already runs in). Railway load-balances requests across
   * them, and every replica shares the service's one volume. Omit it and
   * the current count is left alone.
   */
  replicas?: number;
  /**
   * Resource limits of each replica: Railway's *Resource Limits*
   * (`deploy.limitOverride`). A limit left out is left as it is; omit the
   * prop and the current limits are left alone.
   */
  limits?: ServiceLimits;
  /**
   * Port the process listens on. Written to `PORT` and used as the
   * generated `*.up.railway.app` `targetPort`. Default is `3000` for
   * Effect-native (`main`) Services. Pass `5678` for
   * `hashicorp/http-echo`.
   */
  port?: number;
  /**
   * Whether to create and manage a generated `*.up.railway.app` domain.
   * Adopting a service takes its existing generated domain with it, the
   * way adopting a Worker takes its `workers.dev` URL, so no second
   * hostname is minted. Other unowned generated or custom domains are not
   * removed.
   * @default true
   */
  publicDomain?: boolean;
  /**
   * DNS label to claim for the generated domain, so its URL is
   * `https://{subdomain}.up.railway.app` and known before the service
   * exists. The label is global across Railway: a label another service
   * holds fails the deploy. Ignored when {@link publicDomain} is `false`.
   * @default the name Railway generates (`{name}-{environment}`)
   */
  subdomain?: string;
  /**
   * Additional environment variables. Merged after binding-injected
   * `env`. Upserted as service-scoped Railway variables with
   * `skipDeploys: true`; this Service owns the subsequent deploy.
   */
  env?: Record<string, any>;
  /**
   * Private-mesh RPC token. Minted by a child `Alchemy.Random`
   * (`{logicalId}RpcToken`) and persisted in state. Set automatically for
   * a `main` program; other Services serve no RPC and get none.
   */
  rpcToken?: Redacted.Redacted<string>;
  /**
   * Bundler configuration for `main`: rolldown `input`/`output`
   * overrides, plus `install` for packages that must ship as real
   * `node_modules` (see {@link RailwayBuildOptions}).
   */
  build?: RailwayBuildOptions;
  /**
   * Extra files/directories copied into `/app` in the generated
   * Dockerfile (`COPY dest /app/dest`). Website composites use this to
   * bake the framework `clientDirectory` (or Next.js `.next`) so asset
   * changes rebuild on Railway.
   */
  extraFiles?: ReadonlyArray<ExtraFile>;
  /**
   * Named export to load from `main`.
   *
   * @default "default"
   */
  handler?: string;
  /**
   * Service name. Unique per Project. If omitted, a unique name is
   * generated from the stack, stage and logical ID. Changing it updates
   * in place via `serviceUpdate`.
   */
  name?: string;
  /**
   * GitHub repository (`owner/repo`). Creates/syncs
   * `serviceCreate.source.repo` / `serviceInstanceUpdate.source.repo`.
   * Mutually exclusive with the public-image and `main` paths. Requires a
   * GitHub connection on the Railway account.
   */
  repo?: string;
  /**
   * GitHub branch for {@link repo}. Passed as `serviceCreate.branch` and
   * synced onto the deployment trigger.
   */
  branch?: string;
  /**
   * "Wait for CI": hold each deployment of a GitHub-sourced service in
   * `WAITING` until every GitHub Actions check suite on the commit has
   * finished, and skip it if one fails (`source.checkSuites` in the
   * environment config). Omit to leave the current Railway setting
   * unchanged. Needs a GitHub workflow that runs on `push`.
   *
   * A new service's first deployment starts when the service is created,
   * before this is written, so it does not wait for CI.
   *
   * Only applies to a {@link repo} service. Setting it on an `image`,
   * `main` or `context` service fails with `ServiceSourceInvalid` before
   * any change is made.
   *
   * @see https://docs.railway.com/deployments/github-autodeploys#wait-for-ci
   */
  waitForChecks?: boolean;
  /**
   * Monorepo subdirectory Railway builds from (`rootDirectory`).
   */
  rootDirectory?: string;
  /**
   * Build command (`pnpm build`). Distinct from hosted
   * {@link RailwayBuildOptions} (`build.install`).
   */
  buildCommand?: string;
  /**
   * Pre-deploy step Railway runs after the image build and before
   * start (migrations, seed). Omit to leave the current Railway setting
   * unchanged. Pass `{ command: null }` to clear it.
   *
   * @see https://docs.railway.com/deployments/pre-deploy-command
   */
  preDeploy?: {
    /**
     * Shell command Railway executes in a separate container after
     * build and before start. Must exit 0 or the deployment fails.
     * Pass `null` to clear it.
     */
    command: string | null;
  };
  /**
   * Start command (`pnpm start`). Pass `null` to clear one the service has,
   * so it runs its image's own command.
   */
  startCommand?: string | null;
  /**
   * HTTP healthcheck path (`/health`). Synced via
   * `serviceInstanceUpdate.healthcheckPath`. Alias of {@link healthcheck}
   * (Railway IaC `healthcheck: "/health"`). Pass `null` for a service that
   * serves no HTTP, so Railway marks it live once it starts.
   * @default "/health" for a `main` program, none otherwise
   */
  healthcheckPath?: string | null;
  /**
   * HTTP healthcheck path. Same as {@link healthcheckPath}; matches
   * Railway IaC `healthcheck`.
   */
  healthcheck?: string;
  /**
   * Healthcheck timeout in seconds.
   */
  healthcheckTimeout?: number;
  /**
   * Cron expression (`cronSchedule`). Observed as `cronSchedule` /
   * `nextCronRunAt`.
   */
  cronSchedule?: string;
  /**
   * Restart policy (`ALWAYS`, `NEVER`, `ON_FAILURE`).
   */
  restartPolicyType?: RestartPolicyType;
  /**
   * Max retries when {@link restartPolicyType} is `ON_FAILURE`.
   */
  restartPolicyMaxRetries?: number;
  /**
   * Drain window in seconds before a replica is stopped.
   */
  drainingSeconds?: number;
  /**
   * Overlap window in seconds while a new replica starts.
   */
  overlapSeconds?: number;
  /**
   * Sleep the application when idle.
   */
  sleepApplication?: boolean;
  /**
   * Whether the service may make outbound IPv6 connections. Written to
   * `deploy.ipv6EgressEnabled` through `environmentPatchCommit`. Omit it
   * and the current Railway setting is left alone.
   */
  ipv6Egress?: boolean;
  /**
   * Auto-deploy toggle (`serviceInstanceAutoDeployUpdate`): redeploy on
   * new commits or image pushes. This is not the image update policy; to
   * choose which image versions Railway takes and when, use
   * {@link imageUpdates}.
   */
  autoUpdates?: boolean;
  /**
   * Image update policy (`source.autoUpdates`): which new versions of
   * {@link image} Railway takes, how it compares tags, and the weekly UTC
   * windows in which it may apply them. This is not the auto-deploy toggle;
   * that is {@link autoUpdates}.
   *
   * Only for a service that runs a public image (`image` without `main`,
   * `context` or `repo`); any other source fails with
   * `Railway.ServiceSourceInvalid`. Railway supports it only for Docker
   * Hub and GHCR images.
   *
   * Omit to leave the current policy alone. Fields you set are converged;
   * fields you leave out keep Railway's value. To clear a schedule (apply
   * updates at any time) pass `schedule: []`. Changing the policy does not
   * redeploy the service.
   */
  imageUpdates?: ImageUpdates;
  /**
   * Dockerfile path relative to {@link rootDirectory}, or to {@link context}
   * for a local context. Setting it builds with the Dockerfile, so it implies
   * `builder: "DOCKERFILE"` and cannot be combined with another
   * {@link builder} (`Railway.ServiceBuilderConflict`).
   * @default "Dockerfile"
   */
  dockerfilePath?: string;
  /**
   * Builder Railway uses to build the service (`DOCKERFILE`, `RAILPACK`,
   * `NIXPACKS`, `HEROKU`, `PAKETO`). Written to `build.builder` through
   * `environmentPatchCommit`. Omit to leave the current Railway setting
   * unchanged.
   *
   * `DOCKERFILE` builds {@link dockerfilePath} (default `"Dockerfile"`).
   * Any other builder fails with `Railway.ServiceBuilderConflict` when
   * {@link dockerfilePath} or a local {@link context} is set, since both
   * build from a Dockerfile; switching to one clears the stored Dockerfile
   * path. Changing the builder redeploys a `repo`, `context` or `main`
   * service; an `image` service is not rebuilt.
   */
  builder?: ServiceBuilder;
  /**
   * Pass `null` to unlink a config-as-code file (`railway.json` /
   * `railway.toml`). Railway applies a linked file over dashboard and API
   * settings, so an adopted service that still links one keeps following it
   * instead of these props. Omit to leave the current link alone. Railway has
   * deprecated config-as-code and no longer accepts new paths, so a file
   * cannot be linked from here.
   */
  configFile?: null;
  /**
   * Git watch patterns that trigger a rebuild.
   */
  watchPatterns?: string[];
  /**
   * Credentials Railway pulls a private {@link image} with (GHCR, Docker Hub,
   * GitLab, …). Railway never returns stored credentials, so Alchemy records
   * a SHA-256 fingerprint of them (`registryCredentialsHash`) and writes them
   * only on create, on adoption, or when the fingerprint changes. Omitting the
   * prop leaves the service's current credentials alone.
   *
   * For GHCR the username is the account and the password a token with
   * `read:packages`.
   */
  registryCredentials?: {
    username: string;
    password: Redacted.Redacted<string>;
  };
}

export type Service = Resource<
  "Railway.Service",
  ServiceProps,
  {
    /** Railway service id. */
    serviceId: string;
    /** Physical service name (unique per project). */
    name: string;
    /** Parent Railway project id. */
    projectId: string;
    /** Environment the instance is deployed in. */
    environmentId: string;
    /** Observed `source.image`, if set. */
    image: string | undefined;
    /** Observed `source.repo` (`owner/repo`), if set. */
    repo: string | undefined;
    /** Observed healthcheck path. */
    healthcheckPath: string | undefined;
    /** Observed healthcheck timeout in seconds. */
    healthcheckTimeout: number | undefined;
    /** Observed replica count, across every region. */
    replicas: number | undefined;
    /** Observed resource limits of each replica, if any are set. */
    limits: ServiceLimits | undefined;
    /** Observed build command. */
    buildCommand: string | undefined;
    /**
     * Observed `build.builder` (`DOCKERFILE`, `RAILPACK`, `NIXPACKS`,
     * `HEROKU`, `PAKETO`). `undefined` when Railway has not stored a value.
     */
    builder: string | undefined;
    /** Observed start command. */
    startCommand: string | undefined;
    /** Observed cron schedule. */
    cronSchedule: string | undefined;
    /** Observed root directory. */
    rootDirectory: string | undefined;
    /**
     * Observed linked config-as-code file (`configFile` / `railwayConfigFile`).
     * `undefined` when no file is linked.
     */
    configFile: string | undefined;
    /**
     * Region the service is placed in. Set when
     * `deploy.multiRegionConfig` has replicas in exactly one region.
     */
    region: string | undefined;
    /**
     * Observed `deploy.ipv6EgressEnabled`. `undefined` when Railway has
     * not stored a value.
     */
    ipv6Egress: boolean | undefined;
    /**
     * Observed image update policy (`source.autoUpdates`), schedule sorted
     * by day and hour. `{}` when Railway has none; `undefined` when the
     * environment config could not be read.
     */
    imageUpdates: ObservedImageUpdates | undefined;
    /**
     * Observed "Wait for CI" (`source.checkSuites`). `false` when it is
     * off; `undefined` when the environment config could not be read.
     */
    waitForChecks: boolean | undefined;
    /** Port published on the generated service domain. */
    port: number | undefined;
    /** Public `https://{domain}` URL (`*.up.railway.app`). */
    url: string | undefined;
    /** Generated Railway service domain hostname. */
    domain: string | undefined;
    /**
     * Internal DNS name on the default private mesh
     * (`{name}.railway.internal`). Derived from the service name — no
     * extra API call.
     */
    dnsName: string;
    /**
     * Shared token for private schemaless RPC. Value of the child
     * `Alchemy.Random` resource. Packed onto callers by `bindService` /
     * `bindFunction`; never send this to the public internet. Empty for a
     * Service without `main`.
     */
    rpcToken: string;
    /** Railway service domain id. */
    domainId: string | undefined;
    /** Latest deployment id, if one exists. */
    deploymentId: string | undefined;
    /** Content hash of the bundled program (empty for public images). */
    code: {
      hash: string;
    };
    /**
     * SHA-256 fingerprint of the registry credentials last written, when
     * `registryCredentials` is set. Never the credentials themselves.
     */
    registryCredentialsHash?: string;
  },
  ServiceBinding,
  Providers
>;

export const isService = (value: unknown): value is Service =>
  typeof value === "object" &&
  value !== null &&
  (value as { Type?: string }).Type === "Railway.Service";

export type ServiceServices = ServerHost;

export type ServiceShape = Main<ServiceServices> & MainRpc<ServiceServices>;

export type ServiceRuntimeContext = RailwayHostRuntimeContext;

const createServiceRuntimeContext = (id: string): ServiceRuntimeContext => {
  const base = createRailwayHostRuntimeContext("Railway.Service")(id);
  const inner = base.serve;
  return Object.assign(base, {
    serve: ((handler, options) =>
      inner(
        (options?.shape === undefined
          ? handler
          : // oxlint-disable-next-line effecttsgo/unsafe-effect-type-assertion -- the RPC server provides the request service at call time
            serveRailwayRpc(options.shape, handler as HttpEffect)) as typeof handler,
        options,
      )) as ServiceRuntimeContext["serve"],
  });
};

/**
 * A Railway.Service is a container in a Project. Point it at a public
 * image (`hashicorp/http-echo`) or an Effect program (`main`). Alchemy
 * stamps the name, creates a `*.up.railway.app` domain via
 * `serviceDomainCreate`, and deploys.
 *
 * @see https://docs.railway.com/guides/services
 *
 * ### Image service
 * Pass `image` without `main`. Railway pulls the image and runs it.
 * `url` is the generated `*.up.railway.app` hostname.
 *
 * **Example:** Public image
 * ```typescript
 * const site = yield* Railway.Project("Site");
 * const api = yield* Railway.Service("Api", {
 *   project: site,
 *   image: "hashicorp/http-echo",
 *   port: 5678,
 * });
 * ```
 *
 * :::caution[Changing `project` replaces the Service]
 * The Service is created in the new Project. The old Service is deleted.
 * :::
 *
 * ### Effect-native Service
 * A Service is a class. `main: import.meta.url` is the bundle
 * entrypoint. Alchemy bundles this file with Rolldown, generates a
 * Dockerfile (`FROM node:26-slim`), and uploads the context. Railway
 * builds the image. `build.install: ["pg"]` ships `pg` unbundled.
 *
 * **Example:** Class + Project + main
 * ```typescript
 * export default class Api extends Railway.Service<Api>()(
 *   "Api",
 *   {
 *     project: Site,
 *     main: import.meta.url,
 *     build: { install: ["pg"] },
 *   },
 *   Effect.gen(function* () {
 *     return {
 *       fetch: Effect.succeed(HttpServerResponse.text("hello")),
 *     };
 *   }),
 * ) {}
 * ```
 *
 * ### Deploy from an external pipeline
 * Create the service before the first build. Use `railway up` in CI to release
 * the application. Changes to instance settings take effect on the next release.
 *
 * ```typescript
 * const web = yield* Railway.Service("Web", {
 *   project,
 *   externalDeploy: true,
 *   port: 3000,
 * });
 * ```
 *
 * ### Local Docker context
 * `context` is a directory Railway builds with `up`. Mutually exclusive
 * with `image` (without `main`) and `repo`. Docker ignore files apply.
 *
 * **Example:** Upload a local Dockerfile
 * ```typescript
 * const api = yield* Railway.Service("Api", {
 *   project: site,
 *   context: "./api",
 *   port: 80,
 * });
 * ```
 *
 * ### The public URL
 * Yield the Service in the Stack. `api.url` is
 * `https://{name}.up.railway.app`.
 *
 * **Example:** Stack output
 * ```typescript
 * export default Alchemy.Stack(
 *   "MyApp",
 *   { providers: Railway.providers(), state: Alchemy.localState() },
 *   Effect.gen(function* () {
 *     const api = yield* Api;
 *     return { url: api.url };
 *   }),
 * );
 * ```
 *
 * ### Adopt an existing service
 * Adopting a service keeps the generated domain it already has, so
 * anything pointing at that hostname keeps working. A service with no
 * generated domain gets one.
 *
 * **Example:** Adopt a dashboard-created service and its domain
 * ```typescript
 * const api = yield* Railway.Service("Api", {
 *   project: site,
 *   name: "api",
 *   image: "hashicorp/http-echo",
 *   port: 5678,
 * }).pipe(Alchemy.adopt(true));
 * // api.url is the service's existing https://api-production.up.railway.app
 * ```
 *
 * ### Private registry image
 * Railway pulls a private `image` with `registryCredentials` (a Pro plan
 * feature). Railway never returns them, so Alchemy records a fingerprint and
 * writes them only when they change; writing them redeploys the service.
 *
 * **Example:** Private GHCR image
 * ```typescript
 * const api = yield* Railway.Service("Api", {
 *   project: site,
 *   image: "ghcr.io/acme/api:latest",
 *   registryCredentials: {
 *     username: "acme-bot",
 *     password: Redacted.make(process.env.GHCR_TOKEN!),
 *   },
 * });
 * ```
 *
 * ### Private service
 * `publicDomain: false` skips the generated `*.up.railway.app` hostname.
 * `url` / `domain` stay unset. Reach it on the private mesh at
 * `{name}.railway.internal`. Unowned generated or custom domains are
 * left alone.
 *
 * **Example:** Private-only service
 * ```typescript
 * const worker = yield* Railway.Service("Worker", {
 *   project: site,
 *   image: "hashicorp/http-echo",
 *   port: 5678,
 *   publicDomain: false,
 * });
 * ```
 *
 * ### Pin a region
 * Omit `region` to leave placement alone. On first create that is the
 * workspace default. Updating `region` moves the replicas in place.
 *
 * **Example:** Region
 * ```typescript
 * const api = yield* Railway.Service("Api", {
 *   project: site,
 *   image: "hashicorp/http-echo",
 *   port: 5678,
 *   region: "us-west2",
 * });
 * ```
 *
 * ### Image update policy
 * `imageUpdates` sets which new versions of `image` Railway takes
 * (`source.autoUpdates`): `type` is `disabled`, `patch` or `minor`,
 * `tagMode` is `semver` or `sha`, and `schedule` lists the weekly UTC
 * windows (`day` 0 is Sunday, `endHour` is exclusive) in which Railway may
 * apply an update. It is separate from `autoUpdates`, the auto-deploy
 * toggle. Docker Hub and GHCR images only. Omit it to leave the policy as
 * it is.
 *
 * **Example:** Patch updates on Saturday mornings
 * ```typescript
 * const db = yield* Railway.Service("Db", {
 *   project: site,
 *   image: "ghcr.io/railwayapp-templates/postgres-ssl:18",
 *   imageUpdates: {
 *     type: "patch",
 *     tagMode: "semver",
 *     schedule: [{ day: 6, startHour: 2, endHour: 6 }],
 *   },
 * });
 * ```
 *
 * ### Healthcheck
 * `healthcheckPath` (or `healthcheck`, matching Railway IaC) is the
 * HTTP path Railway probes. Railway load-balances public traffic
 * across whatever replicas are running. Alchemy does not pin a count.
 *
 * **Example:** Healthcheck
 * ```typescript
 * const api = yield* Railway.Service("Api", {
 *   project: site,
 *   image: "hashicorp/http-echo",
 *   port: 5678,
 *   healthcheck: "/health",
 * });
 * ```
 *
 * :::caution[One volume per service]
 * Railway does not give each replica its own disk. A second volume
 * on one Service fails with `Railway.MultipleVolumes`.
 * :::
 *
 * ### GitHub source
 * `repo` + `branch` is the third source, next to `image` and `main`.
 * Railway must have GitHub connected to the account.
 *
 * **Example:** GitHub repo
 * ```typescript
 * const api = yield* Railway.Service("Api", {
 *   project: site,
 *   repo: "acme/web",
 *   branch: "main",
 *   rootDirectory: "apps/api",
 *   buildCommand: "pnpm build",
 *   startCommand: "pnpm start",
 * });
 * ```
 *
 * **Example:** Build a repo from a Dockerfile
 * ```typescript
 * const api = yield* Railway.Service("Api", {
 *   project: site,
 *   repo: "acme/web",
 *   branch: "main",
 *   builder: "DOCKERFILE",
 *   dockerfilePath: "apps/api/Dockerfile",
 * });
 * ```
 *
 * ### Wait for CI
 * `waitForChecks` holds each GitHub deployment until the commit's GitHub
 * Actions checks pass. It applies to `repo` services only.
 *
 * **Example:** Deploy only green commits
 * ```typescript
 * const api = yield* Railway.Service("Api", {
 *   project: site,
 *   repo: "acme/web",
 *   branch: "main",
 *   waitForChecks: true,
 * });
 * ```
 *
 * ### Pre-deploy
 * Railway runs `preDeploy.command` after the image build and before
 * start — the same setting as the dashboard Pre-deploy Command.
 *
 * **Example:** Run migrations before traffic
 * ```typescript
 * const api = yield* Railway.Service("Api", {
 *   project: site,
 *   image: "hashicorp/http-echo",
 *   preDeploy: { command: "bun --cwd apps/api migrate" },
 * });
 * ```
 *
 * ### IPv6 egress
 * `ipv6Egress` turns outbound IPv6 on or off for the service
 * (`deploy.ipv6EgressEnabled`). Omit it to leave the current setting.
 *
 * **Example:** Enable IPv6 egress
 * ```typescript
 * const api = yield* Railway.Service("Api", {
 *   project: site,
 *   image: "hashicorp/http-echo",
 *   port: 5678,
 *   ipv6Egress: true,
 * });
 * ```
 *
 * ### Unlink config-as-code
 * A linked `railway.json` / `railway.toml` overrides the settings a stack
 * declares. Adopt the service and pass `configFile: null` to unlink it. A
 * file linked again later is reported by drift detection (`alchemy drift` or
 * `deploy --detect-drift`), and the next deploy unlinks it again.
 *
 * **Example:** Adopt a service and unlink its config file
 * ```typescript
 * import { adopt } from "alchemy/AdoptPolicy";
 *
 * const api = yield* Railway.Service("Api", {
 *   project: site,
 *   name: "api", // the existing service's name
 *   repo: "acme/web",
 *   dockerfilePath: "apps/api/Dockerfile",
 *   configFile: null,
 * }).pipe(adopt(true));
 * ```
 *
 * ### Cron
 * `cronSchedule` runs the service on a cron expression.
 *
 * **Example:** Cron schedule
 * ```typescript
 * const worker = yield* Railway.Service("Worker", {
 *   project: site,
 *   image: "hashicorp/http-echo",
 *   cronSchedule: "0 * * * *",
 * });
 * ```
 *
 * ### Mount a disk
 * Bind {@link MountVolume} inside init. Provide {@link MountVolumeLive}.
 *
 * **Example:** Volume
 * ```typescript
 * export default class Api extends Railway.Service<Api>()(
 *   "Api",
 *   { project: Site, image: "hashicorp/http-echo", port: 5678 },
 *   Effect.gen(function* () {
 *     const disk = yield* Railway.MountVolume(Data, { path: "/data" });
 *     return {
 *       fetch: Effect.succeed(HttpServerResponse.text(disk.path)),
 *     };
 *   }).pipe(Effect.provide(Railway.MountVolumeLive)),
 * ) {}
 * ```
 *
 * ### Schemaless RPC
 * Return methods next to `fetch`. Another Service or Function binds
 * this class and calls them over `{name}.railway.internal` with a
 * shared token. Public `*.up.railway.app` requests to `/__rpc__/*`
 * get 401.
 *
 * **Example:** Bind a Service
 * ```typescript
 * export default class Query extends Railway.Service<Query>()(
 *   "Query",
 *   { project: Site, main: import.meta.url },
 *   Effect.gen(function* () {
 *     return {
 *       greet: (name: string) => Effect.succeed(`hello ${name}`),
 *     };
 *   }),
 * ) {}
 *
 * export default class Api extends Railway.Function<Api>()(
 *   "Api",
 *   { project: Site, main: import.meta.url },
 *   Effect.gen(function* () {
 *     const query = yield* Railway.bindService(Query);
 *     return {
 *       fetch: query
 *         .greet("sam")
 *         .pipe(Effect.map((greeting) => HttpServerResponse.text(greeting))),
 *     };
 *   }),
 * ) {}
 * ```
 *
 * ### Module-scope declarations
 * Declare the Project once. Pass it into every child. Resource-valued
 * props accept the resource or an Effect producing it.
 *
 * **Example:** Module-scope Service
 * ```typescript
 * // src/api.ts
 * import * as Railway from "@alchemy.run/railway";
 *
 * export const Site = Railway.Project("Site");
 * export const Api = Railway.Service("Api", {
 *   project: Site,
 *   image: "hashicorp/http-echo",
 *   port: 5678,
 * });
 * ```
 *
 * @resource
 * @product Service
 */
export const Service: Platform<Service, ServiceServices, ServiceShape, ServiceRuntimeContext> =
  Platform("Railway.Service", {
    createRuntimeContext: createServiceRuntimeContext,
    transformProps: (id, props) =>
      Effect.gen(function* () {
        if (globalThis.__ALCHEMY_RUNTIME__) return props;
        const project = Effect.isEffect(props.project)
          ? yield* props.project as Effect.Effect<Project, never, Providers>
          : props.project;
        const environment =
          props.environment === undefined
            ? undefined
            : Effect.isEffect(props.environment)
              ? yield* props.environment as Effect.Effect<ServiceEnvironment, never, Providers>
              : props.environment;
        // Only a hosted program (`main`) serves RPC and reads the token. An
        // image-, repo- or context-built Service gets none: minting one leaves
        // its props unresolved at plan time, so an existing service could not
        // be adopted.
        if (!props.main) return { ...props, project, environment };
        const rpcToken = yield* mintRpcToken(id);
        return { ...props, project, environment, rpcToken };
      }),
  });
