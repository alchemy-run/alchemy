import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import {
  makeLifecycle,
  objectNameOf,
  QuadletPodNameError,
  type FileSpec,
  type QuadletAttributes,
  type QuadletLookup,
  type QuadletProps,
  type QuadletSection,
} from "./internal/quadlet.ts";
import {
  mergeSections,
  renderInstall,
  renderPod,
  type QuadletInstall,
  type TypedPodProps,
} from "./internal/typed.ts";
import type { Providers } from "./Providers.ts";

export interface PodProps extends QuadletProps, TypedPodProps {
  /**
   * Further keys of the `[Pod]` section, for anything the typed props do not
   * cover. A key set here replaces the typed one of the same name, whole.
   * Ports published on the pod are shared by every container in it.
   */
  pod?: QuadletSection;
  /**
   * Start the pod at boot. Renders `[Install] WantedBy=`.
   * @default true
   */
  enabled?: boolean;
  /**
   * The targets that start, require or uphold the pod, replacing the default
   * `WantedBy=`. Ignored when `enabled` is `false`.
   * @default `WantedBy=multi-user.target` (`default.target` for a `user` unit)
   */
  install?: QuadletInstall;
  /**
   * Keep the pod running. `false` leaves it stopped, and stops it when it runs.
   * @default true
   */
  running?: boolean;
}

export interface Pod extends Resource<
  "Quadlet.Pod",
  PodProps,
  QuadletAttributes,
  never,
  Providers,
  QuadletLookup
> {}

/**
 * A Podman pod run by systemd: a `.pod` file that Quadlet turns into a
 * `<name>-pod.service`. The pod's name is also its hostname, which Linux limits
 * to 64 characters: set `hostname` to use a longer name. Containers join it with `Pod=<name>.pod`, share its
 * network namespace, and start after it.
 *
 * ### Grouping containers
 * **Example:** Two containers in one pod
 * ```typescript
 * const pod = yield* Quadlet.Pod("App", {
 *   ports: [{ external: 8080, internal: 80 }],
 * });
 * const web = yield* Quadlet.Container("Web", {
 *   image: "docker.io/library/nginx:1",
 *   pod,
 * });
 * const cache = yield* Quadlet.Container("Cache", {
 *   image: "docker.io/library/redis:7",
 *   pod,
 * });
 * ```
 *
 * @resource
 * @product Pod
 */
export const Pod = Resource<Pod>("Quadlet.Pod");

const HOSTNAME_LIMIT = 64;

const specOf = (props: PodProps, name: string): FileSpec => ({
  kind: "pod",
  name,
  body: mergeSections(renderPod(props), props.pod),
  unit: props.unit,
  service: props.service,
  install: props.enabled !== false,
  installKeys: props.install === undefined ? undefined : renderInstall(props.install),
  scope: props.scope ?? "system",
});

export const PodProvider = () =>
  Provider.effect(
    Pod,
    Effect.gen(function* () {
      const lifecycle = yield* makeLifecycle<PodProps>({
        kind: "pod",
        // The pod is named `systemd-<name>` and that name is its hostname, which Linux caps at 64.
        maxNameLength: HOSTNAME_LIMIT - "systemd-".length,
        validate: (props, name) => {
          const spec = specOf(props, name);
          const hostname = props.hostname ?? props.pod?.HostName;
          const object = objectNameOf(spec);
          return hostname === undefined && object.length > HOSTNAME_LIMIT
            ? new QuadletPodNameError({
                resource: name,
                message: `The pod '${object}' is ${object.length} characters, and its name is its hostname, which Linux limits to ${HOSTNAME_LIMIT}. Use a shorter 'name' or 'PodName', or set 'hostname'.`,
              })
            : undefined;
        },
        specOf,
        mode: "service",
        running: (props) => props.running,
        restartOnChange: true,
        onSectionChange: "update",
      });

      return Pod.Provider.of({
        stables: ["path", "name", "unitName", "scope", "ref"],
        ...lifecycle,
      });
    }),
  );
