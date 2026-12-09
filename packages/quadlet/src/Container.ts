import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import {
  makeLifecycle,
  type QuadletAttributes,
  type QuadletProps,
  type QuadletSection,
} from "./internal/quadlet.ts";
import type { Providers } from "./Providers.ts";

export interface ContainerProps extends QuadletProps {
  /** The container image, rendered as `Image=` in `[Container]`. */
  image: string;
  /**
   * Further keys of the `[Container]` section, such as `Exec`, `Environment`,
   * `PublishPort`, `Volume`, `Network` and `Pod`. `Image` is set by `image`.
   */
  container?: QuadletSection;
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
  Providers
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
 * ### Declaring a container
 * **Example:** A Postgres container
 * ```typescript
 * const db = yield* Quadlet.Container("Postgres", {
 *   name: "postgres",
 *   image: "docker.io/library/postgres:17",
 *   container: {
 *     Environment: ["POSTGRES_PASSWORD=secret"],
 *     PublishPort: "5432:5432",
 *   },
 *   service: { Restart: "always" },
 * });
 * ```
 *
 * **Example:** Declared but stopped
 * ```typescript
 * const job = yield* Quadlet.Container("Job", {
 *   name: "job",
 *   image: "docker.io/library/alpine:3",
 *   container: { Exec: "echo hello" },
 *   running: false,
 * });
 * ```
 *
 * ### Wiring volumes, networks and pods
 * **Example:** A container on a network, with a volume
 * ```typescript
 * const data = yield* Quadlet.Volume("Data", { name: "pg-data" });
 * const net = yield* Quadlet.Network("Net", { name: "backend" });
 * const db = yield* Quadlet.Container("Postgres", {
 *   name: "postgres",
 *   image: "docker.io/library/postgres:17",
 *   container: {
 *     Volume: [Output.interpolate`${data.ref}:/var/lib/postgresql/data`],
 *     Network: net.ref,
 *   },
 * });
 * ```
 *
 * ### Remote hosts
 * **Example:** Run the container on another machine over SSH
 * ```typescript
 * const web = yield* Quadlet.Container("Web", {
 *   name: "web",
 *   image: "docker.io/library/nginx:1",
 *   host: "ssh://deploy@example.com",
 * });
 * ```
 *
 * **Example:** A rootless container that survives logout
 * ```typescript
 * const web = yield* Quadlet.Container("Web", {
 *   name: "web",
 *   image: "docker.io/library/nginx:1",
 *   host: "deploy@example.com",
 *   scope: "user",
 *   linger: true,
 * });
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
        specOf: (props) => ({
          kind: "container",
          name: props.name,
          body: props.container ?? {},
          first: ["Image", props.image],
          unit: props.unit,
          service: props.service,
          install: props.enabled !== false,
          scope: props.scope ?? "system",
        }),
        mode: "service",
        running: (props) => props.running,
        restartOnChange: true,
        onSectionChange: "update",
      });

      return Container.Provider.of({
        list: () => Effect.succeed([]),
        stables: ["path", "name", "unitName", "scope", "ref"],
        ...lifecycle,
      });
    }),
  );
