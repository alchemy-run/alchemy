import * as containers from "@distilled.cloud/bunny/containers";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { subsetDiffers } from "alchemy/Util/equal";
import { reveal } from "alchemy/Util/Redaction";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { looksAlchemyNamed } from "../internal/Ownership.ts";
import type { Providers } from "../Providers.ts";

/** bunny.net answered an application call without the application it should return. */
export class ApplicationUnexpectedResponse extends Data.TaggedError(
  "ApplicationUnexpectedResponse",
)<{
  readonly message: string;
}> {}

/**
 * No searched registry has the image tag. Check the reference and its tag,
 * and pass `registry` for an image in a private registry.
 */
export class ApplicationImageNotFound extends Data.TaggedError("ApplicationImageNotFound")<{
  readonly image: string;
  /** How each searched registry answered, as `<registry id>: <status>`. */
  readonly registries: ReadonlyArray<string>;
}> {
  override get message() {
    return `bunny.net found no image "${this.image}" (${this.registries.join(", ") || "no registry searched"}). Magic Containers needs a tag that exists and a linux/amd64 image.`;
  }
}

/**
 * The application did not reach the wanted status in time. Its containers
 * may still be starting or failing: check the application's logs, then
 * deploy again to keep waiting.
 */
export class ApplicationNotReady extends Data.TaggedError("ApplicationNotReady")<{
  readonly applicationId: string;
  readonly wanted: ApplicationStatus;
  readonly status: ApplicationStatus;
}> {
  override get message() {
    return `bunny.net application ${this.applicationId} is "${this.status}", not "${this.wanted}", after waiting for its rollout.`;
  }
}

/** Status bunny.net reports for an application. */
export type ApplicationStatus =
  | "unknown"
  | "active"
  | "progressing"
  | "inactive"
  | "failing"
  | "suspended";

/** A health check bunny.net runs against a container. */
export interface ApplicationProbe {
  /**
   * How the container is checked: an HTTP GET that must succeed, a TCP
   * connection that must open, or the gRPC health checking protocol.
   */
  type: "http" | "tcp" | "grpc";
  /** Container port the check connects to. */
  port: number;
  /**
   * Path of an `http` check.
   * @default "/"
   */
  path?: string;
  /**
   * Service name of a `grpc` check.
   * @default the server's overall health
   */
  service?: string;
  /** Seconds to wait after the container starts before the first check. */
  initialDelaySeconds?: number;
  /** Seconds between checks. */
  periodSeconds?: number;
  /** Seconds before a check counts as failed. */
  timeoutSeconds?: number;
  /** Consecutive failures before the container counts as unhealthy. */
  failureThreshold?: number;
  /** Consecutive successes before the container counts as healthy again. */
  successThreshold?: number;
}

/** Sticky sessions of a CDN endpoint: requests of one client reach one instance. */
export interface ApplicationStickySessions {
  /**
   * Request headers that identify a client, e.g. `["X-Forwarded-For"]`.
   * @default []
   */
  headers?: string[];
  /**
   * Name of the cookie that identifies a client.
   * @default bunny.net's own session cookie
   */
  cookieName?: string;
}

/** HTTP(S) traffic through bunny.net's CDN, served on a generated hostname. */
export interface ApplicationCdnEndpoint {
  /** @default "cdn" */
  type?: "cdn";
  /** Container port the application listens on. */
  port: number;
  /**
   * Redirect visitors from HTTP to HTTPS on the endpoint's hostname.
   * @default true
   */
  forceSsl?: boolean;
  /**
   * The container serves HTTPS on `port`, so the edge connects to it over TLS.
   * @default false
   */
  originSsl?: boolean;
  /**
   * Route every request of a client to the same instance.
   * @default no sticky sessions
   */
  stickySessions?: ApplicationStickySessions;
}

/** One port of an Anycast endpoint. */
export interface ApplicationAnycastPort {
  /** Container port the application listens on. */
  containerPort: number;
  /**
   * Port opened on the Anycast IP.
   * @default the container port
   */
  exposedPort?: number;
  /**
   * Transport protocols accepted on the port.
   * @default ["tcp"]
   */
  protocols?: ("tcp" | "udp")[];
}

/**
 * Direct TCP/UDP traffic on a dedicated Anycast IPv4 address, without the
 * CDN or its DDoS protection in the path. The IP is billed for as long as
 * the endpoint exists, also while the application is not deployed.
 */
export interface ApplicationAnycastEndpoint {
  type: "anycast";
  /** Ports opened on the Anycast IP. */
  ports: ApplicationAnycastPort[];
}

/** How a container is reached from the internet. */
export type ApplicationEndpoint = ApplicationCdnEndpoint | ApplicationAnycastEndpoint;

/** One container of an application. */
export interface ApplicationContainer {
  /**
   * Image the container runs: `[registry/]namespace/name[:tag][@digest]`,
   * e.g. `traefik/whoami:v1.10`, `ghcr.io/acme/api:1.4.2` or
   * `nginx:1.27@sha256:…`. Without a tag, `latest` is used. The image must
   * be built for linux/amd64.
   *
   * bunny.net resolves the tag to a digest when the reference is first
   * deployed and keeps running that digest until the reference changes, so
   * pin a digest, or change the tag, to roll out a new build.
   */
  image: string;
  /**
   * Id of the registry the image is pulled through: the `registryId` of a
   * `Bunny.Containers.Registry` for a private image.
   * @default public Docker Hub and GitHub Container Registry
   */
  registry?: number;
  /**
   * `always` pulls the image every time an instance starts; `ifNotPresent`
   * reuses the copy a node already has.
   * @default "ifNotPresent"
   */
  imagePullPolicy?: "always" | "ifNotPresent";
  /**
   * Executable and its leading arguments, replacing the image's
   * `ENTRYPOINT`.
   * @default the image's entrypoint
   */
  command?: string[];
  /**
   * Arguments passed to the entrypoint, replacing the image's `CMD`.
   * @default the image's arguments
   */
  args?: string[];
  /**
   * Working directory of the container's process.
   * @default the image's working directory
   */
  workingDirectory?: string;
  /**
   * Environment variables of the container. A `Redacted` value is kept
   * secret in Alchemy's state and plan; bunny.net stores every value as
   * plain text.
   * @default {}
   */
  env?: Record<string, string | Redacted.Redacted<string>>;
  /**
   * Health checks: `startup` holds traffic until the container is up,
   * `readiness` takes an instance out of rotation while it fails, and
   * `liveness` restarts an instance that fails.
   * @default no probes
   */
  probes?: {
    startup?: ApplicationProbe;
    readiness?: ApplicationProbe;
    liveness?: ApplicationProbe;
  };
  /**
   * Endpoints that expose the container, keyed by a name unique within the
   * application. Removing a key deletes the endpoint and its hostname or IP.
   * @default {}
   */
  endpoints?: Record<string, ApplicationEndpoint>;
  /**
   * Where the container mounts the application's `volumes`: volume name to
   * absolute path inside the container.
   * @default {}
   */
  volumeMounts?: Record<string, string>;
}

/** A persistent volume of an application. */
export interface ApplicationVolume {
  /**
   * Size in GB. Each instance that mounts the volume gets its own volume of
   * this size, billed for the provisioned size.
   */
  size: number;
}

export interface ApplicationProps extends ApplicationContainer {
  /**
   * Name of the application: letters, digits, hyphens and spaces. If
   * omitted, a unique name is generated.
   *
   * Changing it replaces the application, with new endpoint hostnames.
   */
  name?: string;
  /**
   * Containers that run beside the main one, keyed by name. They share the
   * main container's network namespace and reach each other on `localhost`.
   * The main container, described by the top-level props, is named `app`.
   * @default {}
   */
  containers?: Record<string, ApplicationContainer>;
  /**
   * Persistent volumes, keyed by name, that containers mount through
   * `volumeMounts`. Removing a volume deletes its data.
   * @default {}
   */
  volumes?: Record<string, ApplicationVolume>;
  /**
   * Instances per region: bunny.net adds instances as CPU usage rises, up
   * to `max`, and removes them down to `min`.
   * @default { min: 1, max: 1 }
   */
  autoscaling?: {
    /** @default 1 */
    min?: number;
    /** @default the value of `min` */
    max?: number;
  };
  /**
   * Regions the application always runs in, by region id (`DE`, `NY`, `SG`,
   * …).
   * @default ["DE"]
   */
  regions?: string[];
  /**
   * Further regions bunny.net may start instances in when traffic from
   * there grows (autoprovisioning).
   * @default []
   */
  additionalRegions?: string[];
  /**
   * Most regions the application may run in at once.
   * @default no limit
   */
  maxRegions?: number;
  /**
   * What happens when a region fails to roll out a new version: `rollback`
   * returns it to the previous version, `complete` leaves the new one.
   * @default "rollback"
   */
  rollingUpdateFailurePolicy?: "rollback" | "complete";
  /**
   * Whether the application runs. `false` keeps the configuration, its
   * endpoints and volumes, and stops every instance.
   * @default true
   */
  deploy?: boolean;
}

/** An endpoint of a deployed application. */
export interface ApplicationEndpointAttributes {
  /** Id of the endpoint. */
  endpointId: string;
  /** Name of the container the endpoint exposes. */
  container: string;
  /** Kind of endpoint. */
  type: "cdn" | "anycast";
  /** Public host: a hostname for `cdn`, `<ip>:<port>` for `anycast`. */
  host: string;
  /** `https://` URL of a `cdn` endpoint. */
  url: string | undefined;
  /** Anycast IPv4 address of an `anycast` endpoint. */
  ip: string | undefined;
  /** Id of the pull zone that serves a `cdn` endpoint. */
  pullZoneId: number | undefined;
}

export interface ApplicationAttributes {
  /** Id of the application. */
  applicationId: string;
  /** Name of the application. */
  name: string;
  /** URL-safe alias of the application, unique in the account. */
  slug: string | undefined;
  /**
   * Status when the deploy finished: `active` for a running application,
   * `inactive` for one deployed with `deploy: false`.
   */
  status: ApplicationStatus;
  /**
   * `https://` URL of the CDN endpoint bunny.net shows for the application, if
   * it has one. `endpoints` has the URL of each endpoint by name.
   */
  url: string | undefined;
  /** Endpoints of the application, keyed by name. */
  endpoints: Record<string, ApplicationEndpointAttributes>;
  /** Anycast IPv4 addresses of the application's `anycast` endpoints. */
  anycastIps: string[];
  /** Container template ids, keyed by container name. */
  containers: Record<string, string>;
  /** Volume sizes in GB, keyed by volume name. */
  volumes: Record<string, number>;
  /** Regions the application always runs in. */
  regions: string[];
}

/**
 * Props for {@link Application.lookup}: find an application this stack
 * doesn't manage by its name.
 */
export interface ApplicationLookup {
  /** Name of the application. */
  name: string;
}

export type Application = Resource<
  "Bunny.Containers.Application",
  ApplicationProps,
  ApplicationAttributes,
  never,
  Providers,
  ApplicationLookup
>;

/**
 * A bunny.net Magic Containers application: one or more containers that run
 * together in the regions you choose, scale with CPU usage, and are reached
 * through CDN or Anycast endpoints. CPU and memory are billed for what the
 * containers use, per second.
 *
 * A deploy returns once the application reports `active`. Changing a
 * container (its image, environment, command, probes or mounts) starts a
 * rolling update, which takes a minute or two; scaling and region changes
 * apply at once.
 *
 * bunny.net has no tags or labels. Alchemy recognises an application as its
 * own by the generated name; one found under a `name` you chose, with no
 * prior state, is treated as someone else's until you deploy with `--adopt`.
 * @see https://docs.bunny.net/docs/magic-containers-overview
 *
 * ### Running a container
 * **Example:** A public image behind a CDN endpoint
 * ```typescript
 * const api = yield* Bunny.Containers.Application("Api", {
 *   image: "traefik/whoami:v1.10",
 *   endpoints: { web: { port: 80 } },
 * });
 * // api.url is https://mc-….bunny.run
 * ```
 *
 * **Example:** Environment variables, a command and a health check
 * ```typescript
 * const api = yield* Bunny.Containers.Application("Api", {
 *   image: "ghcr.io/acme/api:1.4.2",
 *   command: ["/app/server"],
 *   args: ["--port", "8080"],
 *   env: {
 *     LOG_LEVEL: "info",
 *     DATABASE_URL: yield* Config.redacted("DATABASE_URL"),
 *   },
 *   probes: {
 *     readiness: { type: "http", port: 8080, path: "/health" },
 *   },
 *   endpoints: { web: { port: 8080 } },
 * });
 * ```
 *
 * **Example:** A private image through a registry
 * ```typescript
 * const ghcr = yield* Bunny.Containers.Registry("Ghcr", {
 *   type: "gitHub",
 *   userName: "acme",
 *   password: yield* Config.redacted("GHCR_TOKEN"),
 * });
 *
 * const api = yield* Bunny.Containers.Application("Api", {
 *   image: "ghcr.io/acme/api:1.4.2",
 *   registry: ghcr.registryId,
 *   endpoints: { web: { port: 8080 } },
 * });
 * ```
 *
 * ### Regions and scaling
 * **Example:** Two regions, up to five instances in each
 * ```typescript
 * const api = yield* Bunny.Containers.Application("Api", {
 *   image: "traefik/whoami:v1.10",
 *   endpoints: { web: { port: 80 } },
 *   regions: ["DE", "NY"],
 *   autoscaling: { min: 1, max: 5 },
 * });
 * ```
 *
 * **Example:** Let bunny.net add regions as traffic grows
 * ```typescript
 * const api = yield* Bunny.Containers.Application("Api", {
 *   image: "traefik/whoami:v1.10",
 *   endpoints: { web: { port: 80 } },
 *   regions: ["DE"],
 *   additionalRegions: ["NY", "SG"],
 *   maxRegions: 2,
 * });
 * ```
 *
 * ### Endpoints
 * **Example:** Sticky sessions on a CDN endpoint
 * ```typescript
 * const chat = yield* Bunny.Containers.Application("Chat", {
 *   image: "ghcr.io/acme/chat:2.0.0",
 *   endpoints: {
 *     web: { port: 3000, stickySessions: { headers: ["X-Forwarded-For"] } },
 *   },
 * });
 * ```
 *
 * **Example:** A TCP service on an Anycast IP
 * ```typescript
 * const redis = yield* Bunny.Containers.Application("Redis", {
 *   image: "redis:7.4",
 *   endpoints: {
 *     redis: { type: "anycast", ports: [{ containerPort: 6379 }] },
 *   },
 * });
 * // redis.anycastIps is ["194.…"]
 * ```
 *
 * ### Volumes
 * **Example:** Keep a database's files across restarts
 * ```typescript
 * const db = yield* Bunny.Containers.Application("Db", {
 *   image: "postgres:17",
 *   env: { POSTGRES_PASSWORD: yield* Config.redacted("POSTGRES_PASSWORD") },
 *   volumes: { data: { size: 10 } },
 *   volumeMounts: { data: "/var/lib/postgresql/data" },
 * });
 * ```
 *
 * ### Several containers
 * **Example:** A sidecar that shares the main container's network
 * ```typescript
 * const api = yield* Bunny.Containers.Application("Api", {
 *   image: "ghcr.io/acme/api:1.4.2",
 *   env: { REDIS_URL: "redis://localhost:6379" },
 *   endpoints: { web: { port: 8080 } },
 *   containers: {
 *     cache: { image: "redis:7.4" },
 *   },
 * });
 * ```
 *
 * ### Stopping an application
 * **Example:** Keep the configuration without running instances
 * ```typescript
 * const api = yield* Bunny.Containers.Application("Api", {
 *   image: "traefik/whoami:v1.10",
 *   endpoints: { web: { port: 80 } },
 *   deploy: false,
 * });
 * ```
 *
 * ### Looking up an existing application
 * **Example:** Reference an application created in the dashboard
 * ```typescript
 * const legacy = Bunny.Containers.Application.lookup({ name: "legacy-api" });
 * ```
 *
 * @resource
 * @product Magic Containers
 */
export const Application = Resource<Application>("Bunny.Containers.Application");

/** Name of the container the top-level props describe. */
const MAIN_CONTAINER = "app";

const DEFAULT_REGION = "DE";

const STATUSES = ["unknown", "active", "progressing", "inactive", "failing", "suspended"] as const;

/** The wire answers PascalCase from some endpoints and camelCase from others. */
const statusOf = (status: string | undefined): ApplicationStatus =>
  STATUSES.find((known) => known === status?.toLowerCase()) ?? "unknown";

const applicationName = (id: string, name: string | undefined) =>
  name
    ? Effect.succeed(name)
    : createPhysicalName({ id, lowercase: true, maxLength: 63, delimiter: "-" });

const byKey =
  <A>(key: (item: A) => string) =>
  (a: A, b: A) =>
    key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0;

const sortedEntries = <A>(record: Record<string, A> | undefined) =>
  Object.entries(record ?? {}).sort(byKey(([key]) => key));

const regionIds = (regions: ReadonlyArray<string>) =>
  [...new Set(regions.map((region) => region.toUpperCase()))].sort();

/** Volumes in `current` that `desired` no longer lists: their data is deleted. */
const droppedVolumes = (
  current: ReadonlyArray<string>,
  desired: Record<string, ApplicationVolume> | undefined,
) => current.filter((name) => desired?.[name] === undefined);

/** Every container of the application, the main one included, by name. */
const containersOf = (props: ApplicationProps): Record<string, ApplicationContainer> => ({
  [MAIN_CONTAINER]: props,
  ...props.containers,
});

/**
 * `[registry/]namespace/name[:tag][@digest]` as the reference bunny.net
 * searches for (it needs a tag) and the digest the user pinned, if any.
 */
const splitImage = (image: string) => {
  const at = image.indexOf("@");
  const reference = at === -1 ? image : image.slice(0, at);
  const tagged = reference.slice(reference.lastIndexOf("/") + 1).includes(":");
  return {
    reference: tagged ? reference : `${reference}:latest`,
    pinned: at === -1 ? undefined : image.slice(at + 1),
  };
};

/** An image reference resolved to the registry and digest bunny.net deploys. */
interface ResolvedImage {
  imageRegistryId: string;
  imageNamespace: string;
  imageName: string;
  imageTag: string;
  /** Digest the tag points at now. */
  digest: string;
  /** Digest the user pinned in the reference. */
  pinned: string | undefined;
}

const probeRequest = (probe: ApplicationProbe | undefined): containers.ContainerProbe | null =>
  probe === undefined
    ? null
    : {
        initialDelaySeconds: probe.initialDelaySeconds,
        periodSeconds: probe.periodSeconds,
        timeoutSeconds: probe.timeoutSeconds,
        failureThreshold: probe.failureThreshold,
        successThreshold: probe.successThreshold,
        httpGet:
          probe.type === "http"
            ? { request: { path: probe.path ?? "/", portNumber: probe.port } }
            : null,
        tcpSocket: probe.type === "tcp" ? { request: { portNumber: probe.port } } : null,
        grpc:
          probe.type === "grpc"
            ? { request: { portNumber: probe.port, serviceName: probe.service } }
            : null,
      };

const endpointRequest = (
  displayName: string,
  endpoint: ApplicationEndpoint,
): containers.EndpointRequest =>
  endpoint.type === "anycast"
    ? {
        displayName,
        anycast: {
          type: "iPv4",
          portMappings: endpoint.ports.map((port) => ({
            containerPort: port.containerPort,
            exposedPort: port.exposedPort ?? port.containerPort,
            protocols: port.protocols ?? ["tcp"],
          })),
        },
      }
    : {
        displayName,
        cdn: {
          isSslEnabled: endpoint.forceSsl ?? true,
          containerUsesHttps: endpoint.originSsl ?? false,
          stickySessions: endpoint.stickySessions
            ? {
                enabled: true,
                sessionHeaders: endpoint.stickySessions.headers ?? [],
                cookieName: endpoint.stickySessions.cookieName,
              }
            : null,
          portMappings: [{ containerPort: endpoint.port }],
        },
      };

/**
 * The complete container as `PATCH /apps/{id}` takes it. Every aspect is
 * stated, also the empty ones: the patch merges, so a key left out keeps
 * what the container has.
 */
const containerRequest = (
  name: string,
  spec: ApplicationContainer,
  image: ResolvedImage,
  observed: containers.ContainerTemplate | undefined,
): containers.ContainerRequest => {
  const sameReference =
    observed !== undefined &&
    observed.imageRegistryId === image.imageRegistryId &&
    observed.imageNamespace === image.imageNamespace &&
    observed.imageName === image.imageName &&
    observed.imageTag === image.imageTag;
  return {
    id: observed?.id,
    name,
    imageRegistryId: image.imageRegistryId,
    imageNamespace: image.imageNamespace,
    imageName: image.imageName,
    imageTag: image.imageTag,
    // A tag is resolved once per reference: an unchanged reference keeps
    // the digest it runs, so a moved tag never rides along with another
    // change.
    imageDigest:
      image.pinned ?? (sameReference ? (observed?.imageDigest ?? image.digest) : image.digest),
    imagePullPolicy: spec.imagePullPolicy ?? "ifNotPresent",
    entryPoint: {
      commandArray: spec.command ?? [],
      argumentsArray: spec.args ?? [],
      workingDirectory: spec.workingDirectory ?? "",
      // The API mirrors the arrays into these strings; empty ones clear them.
      ...(spec.command?.length ? {} : { command: "" }),
      ...(spec.args?.length ? {} : { arguments: "" }),
    },
    probes: {
      startup: probeRequest(spec.probes?.startup),
      readiness: probeRequest(spec.probes?.readiness),
      liveness: probeRequest(spec.probes?.liveness),
    },
    environmentVariables: sortedEntries(spec.env).map(([key, value]) => ({
      name: key,
      value: reveal(value),
    })),
    endpoints: sortedEntries(spec.endpoints).map(([key, endpoint]) =>
      endpointRequest(key, endpoint),
    ),
    volumeMounts: sortedEntries(spec.volumeMounts).map(([volume, mountPath]) => ({
      name: volume,
      mountPath,
    })),
  };
};

/** An observed endpoint in the shape a request states it, to compare the two. */
const observedEndpoint = (endpoint: containers.ContainerEndpoint): containers.EndpointRequest =>
  endpoint.type === "anycast"
    ? {
        displayName: endpoint.displayName,
        anycast: { type: "iPv4", portMappings: endpoint.portMappings },
      }
    : {
        displayName: endpoint.displayName,
        cdn: {
          isSslEnabled: endpoint.isSslEnabled ?? false,
          containerUsesHttps: endpoint.containerUsesHttps ?? false,
          stickySessions: endpoint.stickySessions ?? null,
          portMappings: endpoint.portMappings.map((port) => ({
            containerPort: port.containerPort,
          })),
        },
      };

/** An observed container in the shape a request states it, to compare the two. */
const observedContainer = (template: containers.ContainerTemplate) => ({
  id: template.id,
  name: template.name,
  imageRegistryId: template.imageRegistryId,
  imageNamespace: template.imageNamespace,
  imageName: template.imageName,
  imageTag: template.imageTag,
  imageDigest: template.imageDigest,
  imagePullPolicy: template.imagePullPolicy,
  entryPoint: template.entryPoint,
  probes: template.probes,
  environmentVariables: [...template.environmentVariables].sort(byKey((env) => env.name)),
  endpoints: [...template.endpoints]
    .sort(byKey((endpoint) => endpoint.displayName))
    .map(observedEndpoint),
  volumeMounts: [...template.volumeMounts].sort(byKey((mount) => mount.name)),
});

export const ApplicationProvider = () =>
  Provider.effect(
    Application,
    Effect.gen(function* () {
      const add = yield* containers.addApplication;
      const get = yield* containers.getApplication;
      const patch = yield* containers.patchApplication;
      const del = yield* containers.deleteApplication;
      const list = yield* containers.listApplications;
      const deploy = yield* containers.deployApplication;
      const undeploy = yield* containers.undeployApplication;
      const findImage = yield* containers.findContainerImage;

      const toAttrs = (app: containers.Application): ApplicationAttributes => {
        const endpoints = app.containerTemplates.flatMap((template) =>
          template.endpoints.map(
            (endpoint) =>
              [
                endpoint.displayName,
                {
                  endpointId: endpoint.id,
                  container: template.name,
                  type: endpoint.type === "anycast" ? "anycast" : "cdn",
                  host: endpoint.publicHost,
                  url: endpoint.type === "cdn" ? `https://${endpoint.publicHost}` : undefined,
                  ip: endpoint.type === "anycast" ? endpoint.publicHost.split(":")[0] : undefined,
                  pullZoneId: endpoint.pullZoneId ? Number(endpoint.pullZoneId) : undefined,
                } satisfies ApplicationEndpointAttributes,
              ] as const,
          ),
        );
        const cdn = endpoints
          .map(([, endpoint]) => endpoint.url)
          .filter((url) => url !== undefined);
        const ips = endpoints.map(([, endpoint]) => endpoint.ip).filter((ip) => ip !== undefined);
        return {
          applicationId: app.id,
          name: app.name,
          slug: app.slug ?? undefined,
          status: statusOf(app.status),
          url:
            app.displayEndpoint?.type === "cdn" ? `https://${app.displayEndpoint.address}` : cdn[0],
          endpoints: Object.fromEntries(endpoints),
          anycastIps: [...new Set(ips)].sort(),
          containers: Object.fromEntries(
            app.containerTemplates.map((template) => [template.name, template.id]),
          ),
          volumes: Object.fromEntries(app.volumes.map((volume) => [volume.name, volume.size])),
          regions: regionIds(app.regionSettings.requiredRegionIds),
        };
      };

      const getOrUndefined = (appId: string) =>
        get({ appId }).pipe(
          Effect.catchTag(["ApplicationNotFound", "NotFound"], () => Effect.undefined),
        );

      // Names are not unique; the id is. A name finds the application only
      // when there is no id to go by.
      const observe = Effect.fn(function* (appId: string | undefined, name: string) {
        if (appId !== undefined) {
          const app = yield* getOrUndefined(appId);
          if (app) return app;
        }
        const found = yield* list.items({}).pipe(
          Stream.filter((item) => item.name === name && item.id !== undefined),
          Stream.runHead,
        );
        return found._tag === "Some" && found.value.id !== undefined
          ? yield* getOrUndefined(found.value.id)
          : undefined;
      });

      const resolveImage = Effect.fn(function* (spec: ApplicationContainer) {
        const { reference, pinned } = splitImage(spec.image);
        const found = yield* findImage({
          image: reference,
          registryIds: spec.registry === undefined ? ["dockerhub", "github"] : [`${spec.registry}`],
        });
        const image = found.items?.[0];
        if (!image) {
          return yield* new ApplicationImageNotFound({
            image: spec.image,
            registries: (found.registries ?? []).map(
              (registry) => `${registry.registryId}: ${registry.message ?? registry.status}`,
            ),
          });
        }
        return {
          imageRegistryId: image.registryId,
          imageNamespace: image.imageNamespace,
          imageName: image.imageName,
          imageTag: image.imageTag,
          digest: image.imageDigest,
          pinned,
        } satisfies ResolvedImage;
      });

      /**
       * The application's status once it settles. A rolling update of one
       * instance takes about 90 seconds, so the wait allows three minutes.
       */
      const awaitStatus = Effect.fn(function* (appId: string, wanted: "active" | "inactive") {
        const app = yield* get({ appId }).pipe(
          Effect.repeat({
            schedule: Schedule.spaced("5 seconds"),
            until: (current) => {
              const status = statusOf(current.status);
              return status === wanted || status === "suspended";
            },
            times: 36,
          }),
        );
        const status = statusOf(app.status);
        if (status !== wanted) {
          return yield* new ApplicationNotReady({ applicationId: appId, wanted, status });
        }
        return app;
      });

      return {
        stables: ["applicationId", "name", "slug"],

        list: () =>
          list.items({}).pipe(
            Stream.filter((item) => looksAlchemyNamed(item.name)),
            Stream.mapEffect((item) =>
              item.id === undefined ? Effect.undefined : getOrUndefined(item.id),
            ),
            Stream.filter((app) => app !== undefined),
            Stream.map(toAttrs),
            Stream.runCollect,
            Effect.map((apps) => [...apps]),
          ),

        diff: Effect.fn(function* ({ id, news, output }) {
          if (!isResolved(news) || !output) return undefined;
          const name = yield* applicationName(id, news.name);
          if (name !== output.name) return { action: "replace" } as const;
          const dropped = droppedVolumes(Object.keys(output.volumes), news.volumes);
          if (dropped.length > 0) {
            return {
              action: "update",
              deletes: dropped.map((volume) => ({
                name: `volume ${volume}`,
                type: "Bunny.Containers.Volume",
              })),
            } as const;
          }
          return undefined;
        }),

        read: Effect.fn(function* ({ id, olds, output }) {
          const name = output?.name ?? (yield* applicationName(id, olds?.name));
          const app = yield* observe(output?.applicationId, name);
          if (!app) return undefined;
          // bunny.net has no tags: an application found under an explicit,
          // user-chosen name without prior state may belong to someone else.
          const ours = output !== undefined || olds?.name === undefined;
          return ours ? toAttrs(app) : Unowned(toAttrs(app));
        }),

        reconcile: Effect.fn(function* ({ id, news, output }) {
          const name = output?.name ?? (yield* applicationName(id, news.name));
          const wanted = news.deploy === false ? "inactive" : "active";

          const specs = sortedEntries(containersOf(news));
          const images = yield* Effect.forEach(specs, ([, spec]) => resolveImage(spec));

          /** The desired state, with the ids and digests `app` already has. */
          const desiredFor = (app: containers.Application | undefined) => {
            const min = news.autoscaling?.min ?? 1;
            const required = regionIds(news.regions ?? [DEFAULT_REGION]);
            return {
              autoScaling: { min, max: news.autoscaling?.max ?? min },
              regionSettings: {
                requiredRegionIds: required,
                allowedRegionIds: regionIds([...required, ...(news.additionalRegions ?? [])]),
                maxAllowedRegions: news.maxRegions ?? null,
              },
              rollingUpdateFailurePolicy: news.rollingUpdateFailurePolicy ?? "rollback",
              containerTemplates: specs.map(([container, spec], index) =>
                containerRequest(
                  container,
                  spec,
                  images[index]!,
                  app?.containerTemplates.find((template) => template.name === container),
                ),
              ),
              volumes: sortedEntries(news.volumes).map(([volume, { size }]) => ({
                name: volume,
                size,
              })),
            };
          };

          // Observe, then ensure. Creating an application always deploys it.
          const observed = yield* observe(output?.applicationId, name);
          const created = observed
            ? undefined
            : yield* add({ name, runtimeType: "shared", ...desiredFor(undefined) });
          const existing =
            observed ?? (created?.id === undefined ? undefined : yield* getOrUndefined(created.id));
          if (!existing) {
            return yield* new ApplicationUnexpectedResponse({
              message: `bunny.net did not return the application "${name}" it created`,
            });
          }
          const appId = existing.id;

          // Sync each aspect against what the application has now, and send
          // the ones that differ in a single patch: one rolling update, and
          // containers matched by id, so a retry never adds one twice.
          const desired = desiredFor(existing);
          const containersDiffer =
            subsetDiffers(
              desired.containerTemplates,
              [...existing.containerTemplates]
                .sort(byKey((template) => template.name))
                .map(observedContainer),
            ) ||
            subsetDiffers(
              desired.volumes,
              [...existing.volumes].sort(byKey((volume) => volume.name)),
            );
          const delta = {
            ...(subsetDiffers(desired.autoScaling, existing.autoScaling)
              ? { autoScaling: desired.autoScaling }
              : {}),
            ...(subsetDiffers(desired.regionSettings, {
              ...existing.regionSettings,
              requiredRegionIds: regionIds(existing.regionSettings.requiredRegionIds),
              allowedRegionIds: regionIds(existing.regionSettings.allowedRegionIds),
              maxAllowedRegions: existing.regionSettings.maxAllowedRegions ?? null,
            })
              ? { regionSettings: desired.regionSettings }
              : {}),
            ...(desired.rollingUpdateFailurePolicy !==
            existing.rollingUpdateFailurePolicy.toLowerCase()
              ? { rollingUpdateFailurePolicy: desired.rollingUpdateFailurePolicy }
              : {}),
            // Mounts name volumes, so the two travel together.
            ...(containersDiffer
              ? { containerTemplates: desired.containerTemplates, volumes: desired.volumes }
              : {}),
          };
          const patched =
            Object.keys(delta).length === 0
              ? existing
              : yield* patch({
                  appId,
                  ...delta,
                  // A patch deploys an undeployed application unless told not to.
                  ...(wanted === "inactive" ? { deploy: false } : {}),
                });

          // Deploy or undeploy to the wanted state; both are idempotent, and
          // answer 409 while an earlier rollout is still being scheduled.
          const status = statusOf(patched.status);
          if (wanted === "active" && status === "inactive") {
            yield* deploy({ appId }).pipe(
              Effect.retry({
                while: (error) => error._tag === "Conflict",
                schedule: Schedule.spaced("3 seconds"),
                times: 10,
              }),
            );
          }
          if (wanted === "inactive" && status !== "inactive") {
            yield* undeploy({ appId }).pipe(
              Effect.retry({
                while: (error) => error._tag === "Conflict",
                schedule: Schedule.spaced("3 seconds"),
                times: 10,
              }),
            );
          }

          return toAttrs(yield* awaitStatus(appId, wanted));
        }),

        // Deleting the application deletes its containers, endpoints, pull
        // zones, Anycast IPs and volumes with it.
        delete: Effect.fn(function* ({ output }) {
          yield* del({ appId: output.applicationId }).pipe(
            Effect.catchTag("NotFound", () => Effect.void),
          );
        }),

        lookup: Effect.fn(function* ({ name }) {
          const app = yield* observe(undefined, name);
          return app ? toAttrs(app) : undefined;
        }),
      };
    }),
  );
