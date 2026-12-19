import {
  imageSourceKind,
  makeContainerImageSource,
  validateImageSource,
  type BundledImageSource,
  type DockerfileImageSource,
  type ImageSourceLike,
} from "@alchemy.run/docker/ImageSource";
import * as containers from "@distilled.cloud/bunny/containers";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved, stripExportEffects } from "alchemy/Diff";
import type { InputProps, PropsInput } from "alchemy/Input";
import * as Output from "alchemy/Output";
import { createPhysicalName } from "alchemy/PhysicalName";
import { Platform, type Main, type PlatformProps } from "alchemy/Platform";
import * as Provider from "alchemy/Provider";
import type { Resource, ResourceBinding } from "alchemy/Resource";
import { createHostRuntimeContext, type HostRuntimeContext } from "alchemy/Runtime/Process";
import type { ServerHost } from "alchemy/Runtime/ServerHost";
import { envStrings } from "alchemy/RuntimeContext";
import { Stack } from "alchemy/Stack";
import { subsetDiffers } from "alchemy/Util/equal";
import { reveal } from "alchemy/Util/Redaction";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { looksAlchemyNamed } from "../internal/Ownership.ts";
import type { Providers } from "../Providers.ts";
import type { Registry } from "./Registry.ts";

export type { InferEnv } from "./InferEnv.ts";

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
 * The application has no image to run. Set exactly one source: `image` (a
 * registry reference), `context` / `dockerfile` (your own Dockerfile), or
 * `main` (a program Alchemy bundles).
 */
export class ApplicationSourceMissing extends Data.TaggedError("ApplicationSourceMissing")<{
  readonly id: string;
}> {
  override get message() {
    return `Bunny.Containers.Application "${this.id}" has no image source: set 'image', 'context' or 'main'.`;
  }
}

/**
 * An image Alchemy builds (`main`, `context` or `dockerfile`) needs a
 * registry to be pushed to, and bunny.net's own registry does not accept an
 * account API key. Set `push.repository` to a repository bunny.net can pull,
 * for example `ghcr.io/<owner>/<name>`.
 */
export class ApplicationPushTargetRequired extends Data.TaggedError(
  "ApplicationPushTargetRequired",
)<{
  readonly id: string;
}> {
  override get message() {
    return `Bunny.Containers.Application "${this.id}" builds its image, so it needs 'push.repository': the registry repository the image is pushed to and bunny.net pulls it from.`;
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

/** How a container runs, whatever its image comes from. */
export interface ApplicationContainerSettings {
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

/** A container that runs beside the main one, from a registry image. */
export interface ApplicationContainer extends ApplicationContainerSettings {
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
   * Registry the image is pulled through: a `Bunny.Containers.Registry`, or
   * its `registryId`. Needed for a private image, and for any image on a
   * host other than Docker Hub and GitHub Container Registry.
   * @default public Docker Hub and GitHub Container Registry
   */
  registry?: number | ApplicationRegistry;
  /**
   * Environment variables of the container. A `Redacted` value is kept
   * secret in Alchemy's state and plan; bunny.net stores every value as
   * plain text.
   * @default {}
   */
  env?: Record<string, string | Redacted.Redacted<string>>;
}

/** A registry bunny.net pulls an image through: a `Bunny.Containers.Registry`. */
export interface ApplicationRegistry {
  /** Id of the registry. */
  readonly registryId: number;
}

/**
 * Where an image Alchemy builds is pushed, and where bunny.net pulls it
 * from.
 */
export interface ApplicationPushTarget {
  /**
   * Repository the image is pushed to, with its registry host and without a
   * tag: `ghcr.io/acme/api`, `docker.io/acme/api`,
   * `registry.example.com/team/api`. Each build is pushed under a tag made
   * of its content hash. A host other than Docker Hub needs a namespace
   * between the host and the name.
   *
   * bunny.net must be able to pull it: a public repository on Docker Hub or
   * GitHub Container Registry needs nothing more; for any other, pass a
   * `Bunny.Containers.Registry` as `registry`.
   */
  repository: string;
  /**
   * User the image is pushed as.
   * @default the deploying machine's own `docker login`
   */
  username?: string;
  /**
   * Password or access token of `username`.
   * @default the deploying machine's own `docker login`
   */
  password?: Redacted.Redacted<string>;
}

/** A persistent volume of an application. */
export interface ApplicationVolume {
  /**
   * Size in GB. Each instance that mounts the volume gets its own volume of
   * this size, billed for the provisioned size.
   */
  size: number;
}

export interface ApplicationPropsBase<Env extends Record<string, any> = Record<string, any>>
  extends ApplicationContainerSettings, PlatformProps {
  /**
   * Environment variables of the main container. Values may be literals,
   * `Config` values and other resources' outputs; anything that isn't a
   * string is stored as JSON. A `Redacted` value is kept secret in Alchemy's
   * state and plan; bunny.net stores every value as plain text. Entries
   * override the ones bindings add.
   *
   * `Bunny.Containers.InferEnv` types an async program's environment from
   * these keys.
   * @default {}
   */
  env?: Env;
  /**
   * Registry the main container's image is pulled through: a
   * `Bunny.Containers.Registry` (the resource, or the Effect that declares
   * it), or its `registryId`. Needed for a private image, and for any image
   * on a host other than Docker Hub and GitHub Container Registry.
   * @default public Docker Hub and GitHub Container Registry
   */
  registry?: number | ApplicationRegistry | Effect.Effect<Registry, never, Providers>;
  /**
   * Port a bundled program (`main`) listens on. It is written to `PORT`,
   * which the Effect form's HTTP server binds, and it is the port of the
   * CDN endpoint a program gets when `endpoints` is not set.
   * @default 8080
   */
  port?: number;
  /**
   * Where the image is pushed when Alchemy builds it (`main`, `context` or
   * `dockerfile`). Required for those sources; unused for a registry
   * `image`. The pushed images stay in the repository when the application
   * is destroyed.
   */
  push?: ApplicationPushTarget;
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
   * endpoints and volumes, and stops every instance. bunny.net deploys every
   * application it creates, so a new one is undeployed right away and may
   * still run one instance for up to 30 seconds.
   * @default true
   */
  deploy?: boolean;
}

/** Run a pre-built registry image as it is. */
export interface ImageApplicationProps<
  Env extends Record<string, any> = Record<string, any>,
> extends ApplicationPropsBase<Env> {
  /**
   * Image the main container runs:
   * `[registry/]namespace/name[:tag][@digest]`, e.g. `traefik/whoami:v1.10`,
   * `ghcr.io/acme/api:1.4.2` or `nginx:1.27@sha256:…`. Without a tag,
   * `latest` is used. The image must be built for linux/amd64.
   *
   * bunny.net resolves the tag to a digest when the reference is first
   * deployed and keeps running that digest until the reference changes, so
   * pin a digest, or change the tag, to roll out a new build.
   */
  image: string;
}

/**
 * Build your own Dockerfile (`context`, `dockerfile`) for linux/amd64 with
 * the local Docker CLI, push it to `push.repository`, and run it.
 */
export interface DockerfileApplicationProps<Env extends Record<string, any> = Record<string, any>>
  extends ApplicationPropsBase<Env>, DockerfileImageSource {}

/**
 * Bundle a program (`main`) into an image, on the Node.js base image or the
 * base `image` you name, push it to `push.repository`, and run it.
 */
export interface BundledApplicationProps<Env extends Record<string, any> = Record<string, any>>
  extends ApplicationPropsBase<Env>, BundledImageSource {}

/**
 * Application props. The main container's image comes from exactly one of
 * three sources, flat on the props: `image` (a registry reference),
 * `context` / `dockerfile` (your own Dockerfile), or `main` (a bundled
 * program, optionally on a base `image`).
 */
export type ApplicationProps<Env extends Record<string, any> = Record<string, any>> =
  | ImageApplicationProps<Env>
  | DockerfileApplicationProps<Env>
  | BundledApplicationProps<Env>;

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
  /**
   * Content hash of the image Alchemy built for the main container, which is
   * also its tag in `push.repository`. `undefined` for a registry `image`.
   */
  codeHash: string | undefined;
}

/**
 * What a binding attaches to an application: environment variables of the
 * main container, merged under the application's own `env`.
 */
export interface ApplicationBinding {
  env?: Record<string, unknown>;
}

/**
 * Props for {@link Application.lookup}: find an application this stack
 * doesn't manage by its name.
 */
export interface ApplicationLookup {
  /** Name of the application. */
  name: string;
}

export type Application<Env extends Record<string, any> = Record<string, any>> = Resource<
  "Bunny.Containers.Application",
  ApplicationProps<Env>,
  ApplicationAttributes,
  ApplicationBinding,
  Providers,
  ApplicationLookup
>;

/** Services an Effect application's Construction can use. */
export type ApplicationServices = ServerHost;

/** What an Effect application returns: a `fetch` handler and/or a `run` program. */
export type ApplicationShape = Main<ApplicationServices>;

/**
 * The runtime context of an Effect application. Bound values are
 * environment variables of the container: `set` declares one at deploy and
 * `get` reads it in the running process, with a bound secret still
 * `Redacted`.
 *
 * bunny.net issues no workload identity token to a container, so there is no
 * `oidcToken`: a binding to another cloud gets a key in the environment.
 */
export type ApplicationRuntimeContext = HostRuntimeContext;

/**
 * A bunny.net Magic Containers application: one or more containers that run
 * together in the regions you choose, scale with CPU usage, and are reached
 * through CDN or Anycast endpoints. CPU and memory are billed for what the
 * containers use, per second.
 *
 * The main container's image comes from one of three sources:
 *
 * - `image`: a registry image, run as it is.
 * - `context` / `dockerfile`: your own Dockerfile, built with the local
 *   Docker CLI.
 * - `main`: a program Alchemy bundles into an image. Called as a plain
 *   function, `main` is a complete server (the async form). Declared as a
 *   class with an Effect implementation, its `fetch` handler is served by an
 *   HTTP server Alchemy starts (the Effect form).
 *
 * Alchemy creates and owns the application with its containers, endpoints
 * and volumes. It builds an image for linux/amd64 and pushes it to the
 * repository you name in `push`, but owns neither that repository nor the
 * images in it: they stay when the application is destroyed.
 *
 * A deploy returns once the application reports `active`. Changing a
 * container (its image, environment, command, probes or mounts) starts a
 * rolling update, which takes a minute or two; scaling and region changes
 * apply at once.
 *
 * bunny.net has no tags or labels. Alchemy recognises an application as its
 * own by the generated name; one found under a `name` you chose, with no
 * prior state, is treated as someone else's until you deploy with `--adopt`.
 *
 * :::caution
 * Magic Containers runs linux/amd64 images only. Alchemy builds for that
 * platform, which on an ARM machine means emulation; an `image` you name
 * must have an amd64 variant.
 * :::
 *
 * :::caution
 * An image Alchemy builds needs `push.repository`. bunny.net's own registry
 * (`registry.bunny.net`) does not accept an account API key, so the image
 * goes to a registry you choose, and bunny.net pulls it from there: a public
 * repository on Docker Hub or GitHub Container Registry as it is, any other
 * through a `Bunny.Containers.Registry` passed as `registry`.
 * :::
 *
 * :::caution
 * bunny.net stores every environment variable as plain text, also the ones
 * you pass as `Redacted`. They are kept secret in Alchemy's state and plan
 * only.
 * :::
 * :::caution
 * Changing `name` replaces the application. The new one has a new id and
 * new endpoint hostnames, and the old one stops serving when it is deleted.
 * :::
 * @see https://docs.bunny.net/docs/magic-containers-overview
 *
 * ### Running a registry image
 * **Example:** A public image behind a CDN endpoint
 * ```typescript
 * const api = yield* Bunny.Containers.Application("Api", {
 *   image: "traefik/whoami:v1.10",
 *   endpoints: { web: { port: 80 } },
 * });
 * // api.url is https://mc-….bunny.run
 * ```
 *
 * **Example:** A private image through a registry
 * ```typescript
 * const ghcr = yield* Bunny.Containers.Registry("Ghcr", {
 *   type: "gitHub",
 *   userName: "acme",
 *   password: yield* Config.Redacted("GHCR_TOKEN"),
 * });
 *
 * const api = yield* Bunny.Containers.Application("Api", {
 *   image: "ghcr.io/acme/api:1.4.2",
 *   registry: ghcr.registryId,
 *   endpoints: { web: { port: 8080 } },
 * });
 * ```
 *
 * ### Building a Dockerfile
 * `context` is the build context, relative to where the deploy runs, and
 * `dockerfile` the Dockerfile's path (`<context>/Dockerfile` by default).
 * The image runs with its own `CMD`; nothing is added to its environment.
 * Editing a file of the context plans an update.
 *
 * **Example:** Build, push with credentials, and run
 * ```typescript
 * const web = yield* Bunny.Containers.Application("Web", {
 *   context: "./web",
 *   push: {
 *     repository: "ghcr.io/acme/web",
 *     username: "acme",
 *     password: yield* Config.Redacted("GHCR_TOKEN"),
 *   },
 *   endpoints: { web: { port: 8080 } },
 * });
 * ```
 *
 * **Example:** Build arguments
 * ```typescript
 * const web = yield* Bunny.Containers.Application("Web", {
 *   context: "./web",
 *   build: { args: { MESSAGE: "hello" } },
 *   push: { repository: "ghcr.io/acme/web" },
 *   endpoints: { web: { port: 8080 } },
 * });
 * ```
 *
 * ### Async program
 * Called as a plain function, `main` points at an ordinary server file.
 * Alchemy bundles it as it is, with no Effect runtime, and runs it on
 * Node.js. The server listens on `PORT` and reads `env` from `process.env`;
 * `Bunny.Containers.InferEnv` types those keys. Without `endpoints`, the
 * program gets a CDN endpoint named `web` on its port.
 *
 * **Example:** A Node server with a typed environment
 * ```typescript
 * // alchemy.run.ts
 * export const Api = Bunny.Containers.Application("Api", {
 *   main: "./src/server.ts",
 *   env: { GREETING: "hello", API_KEY: Config.Redacted("API_KEY") },
 *   push: { repository: "ghcr.io/acme/api" },
 * });
 * export type ApiEnv = Bunny.Containers.InferEnv<typeof Api>;
 * ```
 *
 * ```typescript
 * // src/server.ts
 * import { createServer } from "node:http";
 * import type { ApiEnv } from "../alchemy.run.ts";
 *
 * const env = process.env as Partial<ApiEnv>;
 *
 * createServer((_request, response) => {
 *   response.end(env.GREETING);
 * }).listen(Number(process.env.PORT ?? 8080), "0.0.0.0");
 * ```
 *
 * ### Effect program
 * Declared as a class, the file is both the bundle entry
 * (`main: import.meta.url`) and the program. Its outer Effect runs once when
 * the container starts, and at deploy to collect what the program binds;
 * the `fetch` handler it returns runs per request, served on `PORT`. When
 * bunny.net stops the container, in-flight requests finish and the
 * program's scope closes.
 *
 * **Example:** An HTTP handler
 * ```typescript
 * // src/Api.ts
 * export default class Api extends Bunny.Containers.Application<Api>()(
 *   "Api",
 *   { main: import.meta.url, push: { repository: "ghcr.io/acme/api" } },
 *   Effect.gen(function* () {
 *     // init: runs once per container
 *     return {
 *       fetch: Effect.gen(function* () {
 *         // runtime: runs per request
 *         return yield* HttpServerResponse.json({ ok: true });
 *       }),
 *     };
 *   }),
 * ) {}
 * ```
 *
 * **Example:** Pull through a registry and read the environment
 * ```typescript
 * // src/Api.ts
 * const Images = Bunny.Containers.Registry("Images", {
 *   type: "oci",
 *   hostName: "registry.example.com",
 *   userName: "deploy",
 *   password: Config.Redacted("REGISTRY_PASSWORD"),
 * });
 *
 * export default class Api extends Bunny.Containers.Application<Api>()(
 *   "Api",
 *   {
 *     main: import.meta.url,
 *     registry: Images,
 *     push: { repository: "registry.example.com/team/api" },
 *     env: { GREETING: "hello" },
 *   },
 *   Effect.gen(function* () {
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const greeting = yield* Config.String("GREETING");
 *         return yield* HttpServerResponse.json({ greeting });
 *       }).pipe(Effect.orDie),
 *     };
 *   }),
 * ) {}
 * ```
 *
 * ### Storage Bindings
 * An Effect program reads and writes an Edge Storage zone through a
 * binding. Binding the zone in the outer Effect stores the zone's name,
 * region and password in the container's environment, and returns a client
 * whose calls run in `fetch`. bunny.net stores a container's variables as
 * plain text, so the password is not secret at bunny.net. Provide the
 * binding's `*Http` layer on the outer Effect.
 *
 * **Example:** Uploading and downloading files
 * ```typescript
 * // src/Api.ts
 * import * as Bunny from "@alchemy.run/bunny";
 * import * as Effect from "effect/Effect";
 * import * as HttpServerResponse from "effect/http/HttpServerResponse";
 * import * as Stream from "effect/Stream";
 *
 * export const Files = Bunny.Storage.StorageZone("Files", {});
 *
 * export default class Api extends Bunny.Containers.Application<Api>()(
 *   "Api",
 *   { main: import.meta.url, push: { repository: "ghcr.io/acme/api" } },
 *   Effect.gen(function* () {
 *     // init: binds the zone's password into the container
 *     const zone = yield* Files;
 *     const files = yield* Bunny.Storage.ReadWriteZone(zone);
 *     return {
 *       // runtime
 *       fetch: Effect.gen(function* () {
 *         yield* files.uploadFile("notes/hello.txt", "hello");
 *         const file = yield* files.downloadFile("notes/hello.txt");
 *         const text = yield* Stream.mkString(Stream.decodeText(file.body));
 *         return HttpServerResponse.text(text);
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Bunny.Storage.ReadWriteZoneHttp)),
 * ) {}
 * ```
 *
 * ### Magic Containers Bindings
 * `Bunny.Containers.ReadLogs`, `GetStatistics`, `GetOverview`, `Restart`
 * and `Exec` act on another application. The host gets a scoped API key
 * limited to the bound application: the same call on any other application
 * is refused.
 *
 * **Example:** Reading another application's logs and usage
 * ```typescript
 * // src/Dashboard.ts
 * import * as Bunny from "@alchemy.run/bunny";
 * import * as Effect from "effect/Effect";
 * import * as HttpServerResponse from "effect/http/HttpServerResponse";
 * import * as Layer from "effect/Layer";
 *
 * export const Api = Bunny.Containers.Application("Api", {
 *   image: "traefik/whoami:v1.10",
 *   endpoints: { web: { port: 80 } },
 * });
 *
 * export default class Dashboard extends Bunny.Containers.Application<Dashboard>()(
 *   "Dashboard",
 *   { main: import.meta.url, push: { repository: "ghcr.io/acme/dashboard" } },
 *   Effect.gen(function* () {
 *     // init: a scoped key for the logs and statistics of `Api`
 *     const api = yield* Api;
 *     const logs = yield* Bunny.Containers.ReadLogs(api);
 *     const statistics = yield* Bunny.Containers.GetStatistics(api);
 *     return {
 *       // runtime
 *       fetch: Effect.gen(function* () {
 *         const page = yield* logs.search({ limit: 50 });
 *         const usage = yield* statistics.usage();
 *         return yield* HttpServerResponse.json({
 *           messages: (page.items ?? []).map((record) => record.message),
 *           usage,
 *         });
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(
 *     Effect.provide(
 *       Layer.mergeAll(Bunny.Containers.ReadLogsHttp, Bunny.Containers.GetStatisticsHttp),
 *     ),
 *   ),
 * ) {}
 * ```
 *
 * **Example:** Restarting another application
 * ```typescript
 * // init
 * const pods = yield* Bunny.Containers.Restart(api);
 * // runtime
 * yield* pods.restart();
 * ```
 *
 * ### Configuration
 * **Example:** Environment variables, a command and a health check
 * ```typescript
 * const api = yield* Bunny.Containers.Application("Api", {
 *   image: "ghcr.io/acme/api:1.4.2",
 *   command: ["/app/server"],
 *   args: ["--port", "8080"],
 *   env: {
 *     LOG_LEVEL: "info",
 *     DATABASE_URL: yield* Config.Redacted("DATABASE_URL"),
 *   },
 *   probes: {
 *     readiness: { type: "http", port: 8080, path: "/health" },
 *   },
 *   endpoints: { web: { port: 8080 } },
 * });
 * ```
 *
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
 * **Example:** Stop an application and keep its configuration
 * ```typescript
 * const api = yield* Bunny.Containers.Application("Api", {
 *   image: "traefik/whoami:v1.10",
 *   endpoints: { web: { port: 80 } },
 *   deploy: false,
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
 *   env: { POSTGRES_PASSWORD: yield* Config.Redacted("POSTGRES_PASSWORD") },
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
 * ### Packaging
 * A bundled program (`main`) is built with rolldown into one file and put on
 * a Node.js base image (`runtime` picks Node.js or Bun and its version;
 * `image` beside `main` replaces the base). `build` takes bundler options
 * for `main`, and Docker build arguments, secrets and the layer cache for a
 * Dockerfile. Each build is pushed as `<push.repository>:<content hash>`,
 * and the hash is the application's `codeHash`: an unchanged program plans
 * nothing, a changed one plans an update. Without `push.username` and
 * `push.password`, the push uses the deploying machine's own `docker login`.
 *
 * **Example:** Push with the machine's Docker login, pull through a registry
 * ```typescript
 * const images = yield* Bunny.Containers.Registry("Images", {
 *   type: "oci",
 *   hostName: "registry.example.com",
 *   userName: "deploy",
 *   password: yield* Config.Redacted("REGISTRY_PASSWORD"),
 * });
 *
 * const api = yield* Bunny.Containers.Application("Api", {
 *   main: "./src/server.ts",
 *   registry: images.registryId,
 *   push: { repository: "registry.example.com/team/api" },
 * });
 * // api.codeHash is the tag the image was pushed under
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
export const Application: {
  /**
   * Async form: captures the `env` literal so {@link InferEnv} can type the
   * program's environment.
   */
  <const Env extends Record<string, any>, PropsReq = never>(
    id: string,
    props:
      | InputProps<ApplicationProps<Env>>
      | Effect.Effect<InputProps<ApplicationProps<Env>>, never, PropsReq>,
  ): Effect.Effect<Application<Env>, never, Providers | PropsReq>;
} & Platform<Application, ApplicationServices, ApplicationShape, ApplicationRuntimeContext> & {
    /**
     * Reference an application this stack doesn't manage by its name.
     * Resolves during plan/deploy and fails when no such application exists.
     */
    lookup(props: PropsInput<ApplicationLookup>): Application;
  } = Platform("Bunny.Containers.Application", {
  createRuntimeContext: createHostRuntimeContext("Bunny.Containers.Application"),
  // `{ registry: Registry(...) }` at module scope is an Effect. Yield it so
  // the registry is declared and `news.registry` is its attributes.
  transformProps: (_id, props) =>
    Effect.gen(function* () {
      if (globalThis.__ALCHEMY_RUNTIME__ || !Effect.isEffect(props.registry)) return props;
      const registry = yield* props.registry as Effect.Effect<Registry, never, Providers>;
      return { ...props, registry };
    }),
});

/** Name of the container the top-level props describe. */
const MAIN_CONTAINER = "app";

const DEFAULT_REGION = "DE";

/** Port a bundled program listens on when `port` is not set. */
const DEFAULT_PORT = 8080;

/** Magic Containers runs linux/amd64 images only. */
const PLATFORM = "linux/amd64";

/** The generated entry for an Effect `main`: the bootstrap plus the user's module. */
const effectBootstrap =
  (handler: string) =>
  (importPath: string): string =>
    `
import { bootstrap } from "@alchemy.run/bunny/Containers/Bootstrap";
import { ${handler} as entrypoint } from ${JSON.stringify(importPath)};

await bootstrap(entrypoint);
`;

/**
 * How the image source of `props` is bundled, built and hashed. An async
 * `main` (`isExternal`) is bundled as it is, without the bootstrap.
 */
const imageOptions = (id: string, props: ApplicationProps) => {
  const source = props as ImageSourceLike;
  return {
    id,
    source,
    platform: PLATFORM,
    port: props.port ?? DEFAULT_PORT,
    isExternal: props.isExternal,
    bootstrap: effectBootstrap(source.handler ?? "default"),
  };
};

/** Whether Alchemy builds the image of `props`, rather than running a registry image. */
const isBuilt = (props: ApplicationProps) => {
  const kind = imageSourceKind(props as ImageSourceLike);
  return kind === "main" || kind === "context";
};

/** The id of the registry a container pulls through, once the prop is resolved. */
const registryIdOf = (registry: ApplicationPropsBase["registry"]): number | undefined =>
  typeof registry === "number"
    ? registry
    : registry === undefined || Effect.isEffect(registry)
      ? undefined
      : registry.registryId;

/** Environment that bindings attach, later bindings over earlier ones. */
const bindingEnv = (
  bindings: ReadonlyArray<ResourceBinding<ApplicationBinding> & { action?: string }>,
) =>
  bindings
    .filter((binding) => binding.action !== "delete")
    .reduce<Record<string, unknown>>((env, binding) => ({ ...env, ...binding.data?.env }), {});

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
const containersOf = (
  main: ApplicationContainer,
  props: ApplicationPropsBase,
): Record<string, ApplicationContainer> => ({
  [MAIN_CONTAINER]: main,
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
      const stack = yield* Stack;
      const images = yield* makeContainerImageSource;

      const toAttrs = (
        app: containers.Application,
        codeHash: string | undefined,
      ): ApplicationAttributes => {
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
          codeHash,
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
        const registryId = registryIdOf(spec.registry);
        const found = yield* findImage({
          image: reference,
          registryIds: registryId === undefined ? ["dockerhub", "github"] : [`${registryId}`],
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
       * Bundle or build the image of `props` for linux/amd64 and push it to
       * `push.repository` under its content hash.
       */
      const publish = Effect.fn(function* (
        id: string,
        props: ApplicationProps,
        session: { note: (message: string) => Effect.Effect<void> },
      ) {
        const push = props.push;
        if (push === undefined) return yield* new ApplicationPushTargetRequired({ id });
        const repository = push.repository.replace(/\/+$/, "");
        return yield* images.resolve(
          { ...imageOptions(id, props), session },
          {
            repositoryUri: Effect.succeed(repository),
            // A registry has no cheap existence probe every host answers;
            // this runs only when the image changed, and the local build
            // cache makes an unchanged rebuild fast.
            hasTag: () => Effect.succeed(false),
            credentials: Effect.succeed(
              push.username !== undefined && push.password !== undefined
                ? {
                    // Docker keys credentials by host.
                    server: repository.split("/")[0]!,
                    username: push.username,
                    password: push.password,
                  }
                : undefined,
            ),
          },
        );
      });

      /**
       * The application's status once it settles. A rolling update of one
       * instance takes about 90 seconds, so the wait for `active` allows
       * three minutes. An undeploy settles in 1 to 3 seconds, 30 at most
       * when a rollout is under way, so the wait for `inactive` allows one.
       */
      const awaitStatus = Effect.fn(function* (appId: string, wanted: "active" | "inactive") {
        const app = yield* get({ appId }).pipe(
          Effect.repeat({
            schedule: Schedule.spaced(wanted === "active" ? "5 seconds" : "2 seconds"),
            until: (current) => {
              const status = statusOf(current.status);
              return status === wanted || status === "suspended";
            },
            times: wanted === "active" ? 36 : 30,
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

        // A registry can't be deleted while an application pulls through it.
        nuke: { dependsOn: ["Bunny.Containers.Registry"] },

        list: () =>
          list.items({}).pipe(
            Stream.filter((item) => looksAlchemyNamed(item.name)),
            Stream.mapEffect((item) =>
              item.id === undefined ? Effect.undefined : getOrUndefined(item.id),
            ),
            Stream.filter((app) => app !== undefined),
            Stream.map((app) => toAttrs(app, undefined)),
            Stream.runCollect,
            Effect.map((apps) => [...apps]),
          ),

        diff: Effect.fn(function* ({ id, news: desired, output }) {
          // An Effect program's handlers never resolve at plan time; the
          // code hash below stands for them.
          const news = stripExportEffects(desired);
          // Props that are one expression as a whole say nothing yet.
          if (!output || Output.isExpr(news) || Effect.isEffect(news)) return undefined;
          // Without the name an update can't be told from a replacement.
          const declaredName = "name" in news ? news.name : undefined;
          if (!isResolved(declaredName)) return undefined;
          const name = yield* applicationName(id, declaredName);
          if (name !== output.name) return { action: "replace" } as const;
          // The volumes an update deletes follow from `volumes` alone, so
          // they are named while other props (an env value, an image from
          // another resource) are still unresolved too. A `volumes` that is
          // itself unresolved names nothing: its keys are not known yet.
          const declaredVolumes = "volumes" in news ? news.volumes : undefined;
          const dropped = isResolved(declaredVolumes)
            ? droppedVolumes(Object.keys(output.volumes), declaredVolumes)
            : [];
          if (dropped.length > 0) {
            return {
              action: "update",
              deletes: dropped.map((volume) => ({
                name: `volume ${volume}`,
                type: "Bunny.Containers.Volume",
              })),
            } as const;
          }
          if (!isResolved(news)) return undefined;
          // A built image changes with its program or build context, which
          // no prop shows.
          if (isBuilt(news)) {
            const hash = yield* images.hash(imageOptions(id, news));
            if (hash !== output.codeHash) return { action: "update" } as const;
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
          const attrs = toAttrs(app, output?.codeHash);
          return ours ? attrs : Unowned(attrs);
        }),

        reconcile: Effect.fn(function* ({ id, news, output, bindings, session }) {
          const name = output?.name ?? (yield* applicationName(id, news.name));
          const wanted = news.deploy === false ? "inactive" : "active";

          // The main container's image: a registry reference as it is, or
          // one built here and pushed for bunny.net to pull.
          const source = news as ImageSourceLike;
          const kind = imageSourceKind(source);
          yield* validateImageSource(id, source);
          const built = isBuilt(news) ? yield* publish(id, news, session) : undefined;
          const image = built?.imageUri ?? source.image;
          if (image === undefined) return yield* new ApplicationSourceMissing({ id });

          // A bundled program reads its stack and port from the environment
          // and is reachable by default; any other image runs as declared.
          const port = news.port ?? DEFAULT_PORT;
          const main: ApplicationContainer = {
            ...news,
            image,
            registry: registryIdOf(news.registry),
            endpoints: news.endpoints ?? (kind === "main" ? { web: { port } } : undefined),
            env: envStrings({
              ...bindingEnv(bindings),
              ...(kind === "main"
                ? {
                    ALCHEMY_STACK_NAME: stack.name,
                    ALCHEMY_STAGE: stack.stage,
                    ALCHEMY_PHASE: "runtime",
                    PORT: String(port),
                  }
                : {}),
              ...news.env,
            }),
          };

          const specs = sortedEntries(containersOf(main, news));
          const resolved = yield* Effect.forEach(specs, ([container, spec]) =>
            container === MAIN_CONTAINER && built !== undefined
              ? // A tag pushed a moment ago is not always listed yet.
                resolveImage(spec).pipe(
                  Effect.retry({
                    while: (error) => error._tag === "ApplicationImageNotFound",
                    schedule: Schedule.spaced("3 seconds"),
                    times: 5,
                  }),
                )
              : resolveImage(spec),
          );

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
                  resolved[index]!,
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
          // A new application reads `inactive` until its rollout is scheduled,
          // a second or so after the create answers, and then deploys: its
          // first status says nothing, so it counts as deploying. An undeploy
          // sent that early can lose the race for one instance, which starts
          // seconds after the application reads `inactive`; bunny.net removes
          // it by itself within 30 seconds.
          const status = created ? "progressing" : statusOf(patched.status);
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

          const settled = yield* awaitStatus(appId, wanted);
          return toAttrs(settled, built?.codeHash);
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
          return app ? toAttrs(app, undefined) : undefined;
        }),
      };
    }),
  );
