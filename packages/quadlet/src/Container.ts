import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import {
  makeLifecycle,
  type QuadletAttributes,
  type QuadletLookup,
  type QuadletProps,
  type QuadletSection,
} from "./internal/quadlet.ts";
import { mergeSections, renderContainer, type TypedContainerProps } from "./internal/typed.ts";
import type { Providers } from "./Providers.ts";

/** What systemd does when the container exits: the values of `Restart=`. */
export type RestartPolicy =
  | "no"
  | "on-success"
  | "on-failure"
  | "on-abnormal"
  | "on-abort"
  | "always";

/** An image another Quadlet file provides: a `Quadlet.Image` or `Quadlet.Build`. */
export interface ImageReference {
  /** How a Quadlet file refers to it: `<name>.image` or `<name>.build`. */
  readonly ref: string;
  /** Hash of the file that provides it, which changes when the image does. */
  readonly contentHash?: string;
}

export interface ContainerProps extends QuadletProps, TypedContainerProps {
  /**
   * The container image, rendered as `Image=` in `[Container]`: a registry
   * reference, or a `Quadlet.Image` or `Quadlet.Build`.
   *
   * Pass the resource itself, not its `ref`, and the container restarts when
   * the image is pulled or rebuilt: only then does a change to the image reach
   * this container's file. A tag is resolved once on each host, when the image
   * is first pulled, so pin a digest (`image@sha256:…`) to control what runs.
   */
  image: string | ImageReference;
  /**
   * Further keys of the `[Container]` section, for anything the typed props do
   * not cover. A key set here replaces the typed one of the same name, whole.
   * `Image` is set by `image`.
   */
  container?: QuadletSection;
  /**
   * Restart policy, rendered as `Restart=` in `[Service]`.
   * @default systemd's default: the container is not restarted
   */
  restart?: RestartPolicy;
  /**
   * Start the unit at boot. Renders `[Install] WantedBy=`: Quadlet units are
   * generated, so systemd enables them from that section and `systemctl enable`
   * is never involved.
   * @default true
   */
  enabled?: boolean;
  /**
   * Keep the unit running. `false` leaves it stopped, and stops it when it runs.
   * @default true
   */
  running?: boolean;
}

export interface Container extends Resource<
  "Quadlet.Container",
  ContainerProps,
  QuadletAttributes,
  never,
  Providers,
  QuadletLookup
> {}

/**
 * A Podman container run by systemd: a `.container` file that Quadlet turns
 * into a service.
 *
 * Alchemy owns the file and observes the generated service, so the container
 * starts at boot, restarts under systemd's policy, and orders against other
 * units. `foo.container` becomes `foo.service`; `ServiceName=` renames it.
 *
 * The file opens with `# alchemy::` comment lines that brand it with the stack,
 * stage and logical id. A file without them is someone else's: Alchemy refuses
 * to overwrite it unless adoption is enabled, and a file edited by hand is
 * rewritten on the next deploy.
 *
 * Typed props cover the common keys. The `container`, `unit` and `service`
 * sections take any other Quadlet key, and win over a typed prop that sets the
 * same one.
 *
 * `TimeoutStartSec` defaults to 900 seconds: a container that pulls its image
 * when it starts would otherwise be killed by systemd's 90 second default. A
 * `Quadlet.Image` pulls ahead of the container instead.
 *
 * ### Declaring a container
 * **Example:** A web server
 * ```typescript
 * const web = yield* Quadlet.Container("Web", {
 *   image: "docker.io/library/nginx:1",
 *   ports: [{ external: 8080, internal: 80 }],
 *   environment: { NGINX_HOST: "example.com" },
 *   restart: "always",
 * });
 * ```
 *
 * **Example:** Declared but stopped
 * ```typescript
 * const job = yield* Quadlet.Container("Job", {
 *   image: "docker.io/library/alpine:3",
 *   exec: ["echo", "hello"],
 *   running: false,
 * });
 * ```
 *
 * **Example:** Any other Quadlet key
 * ```typescript
 * const web = yield* Quadlet.Container("Web", {
 *   image: "docker.io/library/nginx:1",
 *   container: { PodmanArgs: "--cpus=2", Timezone: "local" },
 *   service: { TimeoutStartSec: "300" },
 *   unit: { After: "network-online.target" },
 * });
 * ```
 *
 * ### Secrets
 * Anything in `environment` is written to the unit file and shows in
 * `systemctl show`. Put credentials in a `Quadlet.Secret`: Podman stores the
 * value and hands it to the container at start. Passing the whole secret
 * restarts the container when its value is rotated.
 *
 * **Example:** A database password as an environment variable
 * ```typescript
 * const password = yield* Quadlet.Secret("DbPassword", {
 *   value: Redacted.make("hunter2"),
 * });
 * const db = yield* Quadlet.Container("Postgres", {
 *   image: "docker.io/library/postgres:17",
 *   secrets: [{ secret: password, type: "env", target: "POSTGRES_PASSWORD" }],
 * });
 * ```
 *
 * ### Wiring volumes, networks and pods
 * **Example:** A container on a network, with a volume
 * ```typescript
 * const data = yield* Quadlet.Volume("Data");
 * const net = yield* Quadlet.Network("Net");
 * const db = yield* Quadlet.Container("Postgres", {
 *   image: "docker.io/library/postgres:17",
 *   volumes: [{ source: data, target: "/var/lib/postgresql/data" }],
 *   networks: [net],
 * });
 * ```
 *
 * **Example:** A container with a static address and an alias
 * ```typescript
 * const web = yield* Quadlet.Container("Web", {
 *   image: "docker.io/library/nginx:1",
 *   networks: [{ network: net, aliases: ["www"], ip: "10.89.0.20" }],
 * });
 * ```
 *
 * ### Health checks
 * **Example:** Restart the container when it turns unhealthy
 * ```typescript
 * const api = yield* Quadlet.Container("Api", {
 *   image: "ghcr.io/acme/api@sha256:0123456789abcdef",
 *   healthCheck: {
 *     command: ["curl", "-f", "http://localhost:8080/health"],
 *     interval: "30s",
 *     retries: 3,
 *     onFailure: "restart",
 *   },
 * });
 * ```
 *
 * ### Remote hosts
 * **Example:** Run the container on another machine over SSH
 * ```typescript
 * const web = yield* Quadlet.Container("Web", {
 *   image: "docker.io/library/nginx:1",
 *   host: "ssh://deploy@example.com",
 * });
 * ```
 *
 * **Example:** A rootless container that survives logout
 * ```typescript
 * const web = yield* Quadlet.Container("Web", {
 *   image: "docker.io/library/nginx:1",
 *   host: "deploy@example.com",
 *   scope: "user",
 *   linger: true,
 * });
 * ```
 *
 * ### Looking up a container
 * **Example:** Reference a file the stack does not manage
 * ```typescript
 * const existing = Quadlet.Container.lookup({ name: "legacy-web" });
 * ```
 *
 * @resource
 * @product Container
 */
export const Container = Resource<Container>("Quadlet.Container");

export const ContainerProvider = () =>
  Provider.effect(
    Container,
    Effect.gen(function* () {
      const lifecycle = yield* makeLifecycle<ContainerProps>({
        kind: "container",
        specOf: (props, name) => ({
          kind: "container",
          name,
          body: mergeSections(renderContainer(props), props.container),
          first: ["Image", typeof props.image === "string" ? props.image : props.image.ref],
          inputs: typeof props.image === "string" ? undefined : props.image.contentHash,
          unit: props.unit,
          // A container that pulls its image inside its own start would hit systemd's 90s default.
          service: mergeSections(
            { TimeoutStartSec: "900", ...(props.restart ? { Restart: props.restart } : {}) },
            props.service,
          ),
          install: props.enabled !== false,
          scope: props.scope ?? "system",
        }),
        mode: "service",
        running: (props) => props.running,
        restartOnChange: true,
        onSectionChange: "update",
      });

      return Container.Provider.of({
        stables: ["path", "name", "unitName", "scope", "ref"],
        ...lifecycle,
      });
    }),
  );
