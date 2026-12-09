import type { ContainerRuntime } from "@alchemy.run/docker/ContainerRuntime";
import type * as Bundle from "alchemy/Bundle/Bundle";
import * as Output from "alchemy/Output";
import { Platform, type Main, type PlatformProps } from "alchemy/Platform";
import * as Provider from "alchemy/Provider";
import type { LookupMethod, Resource } from "alchemy/Resource";
import { createContainerRuntimeContext, type HostRuntimeContext } from "alchemy/Runtime/Process";
import type { ServerHost } from "alchemy/Runtime/ServerHost";
import { envString, packEnvValueKeepRedacted } from "alchemy/RuntimeContext";
import { Stack } from "alchemy/Stack";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import type { PullPolicy } from "./Image.ts";
import { buildSpecOf, prepareBuild, type BuildLikeProps } from "./internal/build.ts";
import { prepareMain } from "./internal/main.ts";
import {
  makeLifecycle,
  QuadletImageSourceError,
  type OwnedSecret,
  type QuadletAttributes,
  type QuadletLookup,
  type QuadletProps,
  type QuadletSection,
} from "./internal/quadlet.ts";
import type { BuildSource, RegistryAuth } from "./internal/stage.ts";
import {
  mergeSections,
  renderContainer,
  renderInstall,
  type QuadletInstall,
  type TypedContainerProps,
} from "./internal/typed.ts";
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

/** Options for the image a container builds from `context` or `dockerfile`. */
export interface ContainerBuild {
  /** Build arguments, as `--build-arg`. They are part of the image's hash, so changing one rebuilds it. */
  args?: Record<string, string>;
  /** Build only this stage of a multi-stage Dockerfile. */
  target?: string;
  /** When to contact the registry for base images. @default "missing" */
  pull?: PullPolicy;
  /**
   * Registry credentials for pulling base images. They are written to a `0600`
   * `auth.json` beside the build and never reach a unit file.
   */
  auth?: RegistryAuth;
}

export interface ContainerProps
  extends QuadletProps, TypedContainerProps, BuildSource, PlatformProps {
  /**
   * Environment injected by the platform: the values a program's bindings and
   * `Config` reads need at run time. Merged after `environment`, and usually
   * not set directly.
   *
   * A `Redacted` value is never written to the unit file. Alchemy stores it as
   * a Podman secret named `<name>-env-<KEY>` and the unit reads it with
   * `Secret=…,type=env`; rotating the value restarts the container. Any other
   * value is written to `Environment=`, as a string, or as JSON when it is not one.
   */
  env?: Record<string, any>;
  /**
   * The container image, rendered as `Image=` in `[Container]`: a registry
   * reference, or a `Quadlet.Image` or `Quadlet.Build`. Exactly one of `image`,
   * `context` / `dockerfile` and `rootfs` is set.
   *
   * Pass the resource itself, not its `ref`, and the container restarts when
   * the image is pulled or rebuilt: only then does a change to the image reach
   * this container's file. A tag is resolved once on each host, when the image
   * is first pulled, so pin a digest (`image@sha256:…`) to control what runs.
   */
  image?: string | ImageReference;
  /**
   * Bundle an Effect program into the image: its entry, usually `import.meta.url`.
   * Alchemy bundles it with rolldown, wraps it in a Dockerfile and builds that on
   * the host. A string `image` beside it is the base the program runs on, and
   * `context` / `dockerfile` build that base from your own Dockerfile.
   *
   * The program rebuilds, and the container restarts, when the bundle changes.
   */
  main?: string;
  /**
   * The runtime a bundled `main` runs on, with the version of the base image's tag.
   * `"node24"` runs on `node:24-slim`, `"bun1.3.13"` on `oven/bun:1.3.13`.
   * @default "node"
   */
  runtime?: ContainerRuntime;
  /**
   * The port a bundled `main` listens on, written to the image's `ENV PORT` and
   * `EXPOSE`. Publish it with `publishPort`.
   */
  port?: number;
  /**
   * The named export to load from `main`.
   * @default "default"
   */
  handler?: string;
  /** Bundler configuration for `main`: tree-shaking purity, externals and so on. */
  bundle?: Bundle.BundleConfig;
  /**
   * Options for the build that `context` or `dockerfile` asks for. Setting
   * them beside `image` is an error: nothing builds that image.
   *
   * A `.container` file cannot build, so Alchemy writes a `.build` file beside
   * it, `<name>-container.build`, copies the context to the host, and points
   * `Image=` at it. A change to any file the build reads rebuilds the image and
   * restarts the container. The built image stays in Podman's store when the
   * container is destroyed.
   */
  build?: ContainerBuild;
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
   * The targets that start, require or uphold the unit, replacing the default
   * `WantedBy=`. Ignored when `enabled` is `false`.
   * @default `WantedBy=multi-user.target` (`default.target` for a `user` unit)
   */
  install?: QuadletInstall;
  /**
   * Keep the unit running. `false` leaves it stopped, and stops it when it runs.
   * @default true
   */
  running?: boolean;
}

/** Services available to an effectful `Container` impl at init time. */
export type ContainerServices = ServerHost;

/** The impl shape for an effectful `Container`: a long-running server returning `{ fetch }`. */
export type ContainerShape = Main<ContainerServices>;

export interface ContainerRuntimeContext extends HostRuntimeContext {
  readonly Type: "Quadlet.Container";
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
 * **Example:** Report ready to systemd only once the container is healthy
 * ```typescript
 * const api = yield* Quadlet.Container("Api", {
 *   image: "ghcr.io/acme/api@sha256:0123456789abcdef",
 *   notify: "healthy",
 *   healthCheck: {
 *     command: ["curl", "-f", "http://localhost:8080/health"],
 *     startup: { command: ["curl", "-f", "http://localhost:8080/ready"], interval: "2s", retries: 30 },
 *   },
 * });
 * ```
 *
 * ### Stopping and limits
 * **Example:** A graceful stop, resource limits and logging
 * ```typescript
 * const worker = yield* Quadlet.Container("Worker", {
 *   image: "ghcr.io/acme/worker@sha256:0123456789abcdef",
 *   stopSignal: "SIGINT",
 *   stopTimeout: 30,
 *   pidsLimit: 256,
 *   shmSize: "128m",
 *   ulimits: { nofile: "4096:8192" },
 *   logDriver: "journald",
 * });
 * ```
 *
 * ### Limits and security
 * **Example:** A read-only container that hides kernel paths and runs with a strict umask
 * ```typescript
 * const api = yield* Quadlet.Container("Api", {
 *   image: "ghcr.io/acme/api@sha256:0123456789abcdef",
 *   readOnly: true,
 *   noNewPrivileges: true,
 *   capabilities: { drop: ["ALL"] },
 *   umask: "0077",
 *   mask: ["/proc/kcore", "/proc/keys"],
 * });
 * ```
 *
 * **Example:** Run a root filesystem that is a directory on the host
 * ```typescript
 * const rescue = yield* Quadlet.Container("Rescue", {
 *   rootfs: "/srv/rootfs/alpine",
 *   exec: ["sleep", "infinity"],
 * });
 * ```
 *
 * ### Starting at boot
 * **Example:** Start with a target other than the default, and skip the wait for the network
 * ```typescript
 * const agent = yield* Quadlet.Container("Agent", {
 *   image: "ghcr.io/acme/agent@sha256:0123456789abcdef",
 *   install: { wantedBy: ["multi-user.target"], alias: ["agent.service"] },
 *   quadlet: { defaultDependencies: false },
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
export const Container: Platform<
  Container,
  ContainerServices,
  ContainerShape,
  ContainerRuntimeContext
> &
  LookupMethod<Container> = Platform("Quadlet.Container", {
  createRuntimeContext: (id: string): ContainerRuntimeContext => {
    const base = createContainerRuntimeContext("Quadlet.Container")(id);
    return {
      ...base,
      Type: "Quadlet.Container",
      // A Redacted stays Redacted, so the provider keeps it in a Podman secret, not the unit file.
      set: (bindingId: string, output: Output.Output) =>
        Effect.sync(() => {
          const key = bindingId.replaceAll(/[^a-zA-Z0-9]/g, "_");
          base.env[key] = output.pipe(Output.map(packEnvValueKeepRedacted));
          return key;
        }),
    };
  },
});

/** Podman secret names allow `[a-zA-Z0-9_.-]`. */
const envSecretName = (name: string, key: string) =>
  `${name}-env-${key}`.replaceAll(/[^a-zA-Z0-9_.-]/g, "_");

/** A `Redacted` string: it is a credential for Podman's secret store, never for the unit file. */
const isRedactedString = (value: unknown): value is Redacted.Redacted<string> =>
  Redacted.isRedacted(value) && typeof Redacted.value(value) === "string";

/** The `Redacted` entries of `env`: each becomes a Podman secret the unit reads as `KEY`. */
const ownedSecretsOf = (props: ContainerProps, name: string): OwnedSecret[] =>
  Object.entries(props.env ?? {}).flatMap(([key, value]) =>
    isRedactedString(value) ? [{ name: envSecretName(name, key), env: key, value }] : [],
  );

/** The props with every plain `env` entry folded into `environment`; a secret of the same name wins. */
const withPlainEnv = (props: ContainerProps, base: Record<string, string>): ContainerProps => {
  const entries = Object.entries(props.env ?? {});
  if (entries.length === 0 && Object.keys(base).length === 0) return props;
  const secrets = new Set(entries.filter(([, value]) => isRedactedString(value)).map(([k]) => k));
  // What the platform sets comes first: `environment` and `env` override it.
  const environment: Record<string, string> = Object.fromEntries([
    ...Object.entries(base),
    ...Object.entries(props.environment ?? {}).filter(([key]) => !secrets.has(key)),
    ...entries.flatMap(([key, value]): Array<[string, string]> => {
      const text = isRedactedString(value) ? undefined : envString(value);
      return text === undefined ? [] : [[key, text]];
    }),
  ]);
  return { ...props, environment };
};

/** The `.build` file a container owns beside its own: `<name>-container.build`. */
const companionNameOf = (name: string) => `${name}-container`;

/** A container runs one image: a registry reference, or the one its own build produces. */
const validateSource = (props: ContainerProps, name: string) => {
  const fail = (message: string) => new QuadletImageSourceError({ resource: name, message });
  const builds = props.context !== undefined || props.dockerfile !== undefined;
  if (props.rootfs !== undefined) {
    // The root filesystem is a directory, not an image: nothing else may supply one.
    if (props.image !== undefined || builds || props.main !== undefined) {
      return fail(
        `Container '${name}' sets 'rootfs' beside 'image', 'context' / 'dockerfile' or 'main': declare exactly one image source.`,
      );
    }
    return undefined;
  }
  if (props.main !== undefined) {
    // The bundle's layer is a `FROM <base>`: a `.build` file is not a reference it can take.
    if (typeof props.image === "object") {
      return fail(
        `Container '${name}' sets 'main' and an image resource: 'main' needs a registry reference as its base, because a Dockerfile 'FROM' cannot name a Quadlet image.`,
      );
    }
    if (props.image !== undefined && builds) {
      return fail(
        `Container '${name}' sets 'main' with both 'image' and 'context' / 'dockerfile': the base is one or the other.`,
      );
    }
    if (typeof props.dockerfile === "object" && props.context !== undefined) {
      return fail(
        `Container '${name}' sets an inline 'dockerfile' and 'context': inline content builds in an empty context, so drop 'context' or pass a Dockerfile path.`,
      );
    }
    if (props.build !== undefined) {
      return fail(
        `Container '${name}' sets 'build' beside 'main': use 'bundle' for the bundler, and set arguments in the 'dockerfile'.`,
      );
    }
    return undefined;
  }
  if (
    props.runtime !== undefined ||
    props.port !== undefined ||
    props.handler !== undefined ||
    props.bundle !== undefined
  ) {
    return fail(
      `Container '${name}' sets 'runtime', 'port', 'handler' or 'bundle' without 'main': they describe a bundled program.`,
    );
  }
  if (props.image === undefined && !builds) {
    return fail(
      `Container '${name}' has no image source: set 'image', 'context' and/or 'dockerfile' to build one, 'main' to bundle a program, or 'rootfs' to run a directory.`,
    );
  }
  if (props.image !== undefined && builds) {
    return fail(
      `Container '${name}' sets both 'image' and 'context' / 'dockerfile': declare exactly one image source.`,
    );
  }
  if (typeof props.dockerfile === "object" && props.context !== undefined) {
    return fail(
      `Container '${name}' sets an inline 'dockerfile' and 'context': inline content builds in an empty context, so drop 'context' or pass a Dockerfile path.`,
    );
  }
  if (props.image !== undefined && props.build !== undefined) {
    return fail(
      `Container '${name}' sets 'build' beside 'image': build options apply to an image Alchemy builds from 'context' / 'dockerfile'.`,
    );
  }
  return undefined;
};

export const ContainerProvider = () =>
  Provider.effect(
    Container,
    Effect.gen(function* () {
      const stack = yield* Stack;
      // The bundled program's bootstrap reads these to rebuild the Stack when the container starts.
      const programEnv = (props: ContainerProps): Record<string, string> => ({
        ALCHEMY_STACK_NAME: stack.name,
        ALCHEMY_STAGE: stack.stage,
        ALCHEMY_PHASE: "runtime",
        ...(props.port === undefined ? {} : { PORT: String(props.port) }),
      });

      const lifecycle = yield* makeLifecycle<ContainerProps>({
        kind: "container",
        validate: (props, name) => validateSource(props, name),
        companionName: companionNameOf,
        // A container that builds its image owns a `.build` file; the lifecycle points `Image=` at it.
        companion: (props, name) => {
          if (
            props.main === undefined &&
            props.context === undefined &&
            props.dockerfile === undefined
          ) {
            return undefined;
          }
          const companionName = companionNameOf(name);
          const build: BuildLikeProps = {
            // A bundled program reads its own context; its environment's is read by the bundler's plan.
            context: props.main === undefined ? props.context : undefined,
            dockerfile: props.main === undefined ? props.dockerfile : undefined,
            buildArgs: props.build?.args,
            target: props.build?.target,
            pull: props.build?.pull,
            auth: props.build?.auth,
            scope: props.scope,
            // The unit is a oneshot that does not stay active, so every start of the container
            // runs it again as a dependency. A cached build is idempotent: do not let systemd's
            // start limit (5 starts in 10 seconds) refuse a deploy that restarts it in a row.
            unit: { StartLimitIntervalSec: "0" },
            // A build pulls its base images and runs its steps inside this start.
            service: { TimeoutStartSec: "900" },
          };
          return {
            name: companionName,
            prepare: (transport) =>
              props.main === undefined
                ? prepareBuild(build, "container", name, transport)
                : prepareMain(
                    build,
                    {
                      main: props.main,
                      runtime: props.runtime,
                      port: props.port,
                      handler: props.handler,
                      bundle: props.bundle,
                      image: typeof props.image === "string" ? props.image : undefined,
                      dockerfile: props.dockerfile,
                      context: props.context,
                      isExternal: props.isExternal,
                    },
                    "container",
                    name,
                    transport,
                  ),
            specOf: (staged) => buildSpecOf(build, companionName, staged),
          };
        },
        ownedSecrets: (props, name) => ownedSecretsOf(props, name),
        specOf: (props, name) => ({
          kind: "container",
          name,
          body: mergeSections(
            renderContainer(withPlainEnv(props, props.main === undefined ? {} : programEnv(props))),
            props.container,
          ),
          first:
            props.image === undefined
              ? undefined
              : ["Image", typeof props.image === "string" ? props.image : props.image.ref],
          inputs: typeof props.image === "object" ? props.image.contentHash : undefined,
          unit: props.unit,
          // A container that pulls its image inside its own start would hit systemd's 90s default.
          service: mergeSections(
            { TimeoutStartSec: "900", ...(props.restart ? { Restart: props.restart } : {}) },
            props.service,
          ),
          install: props.enabled !== false,
          installKeys: props.install === undefined ? undefined : renderInstall(props.install),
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
