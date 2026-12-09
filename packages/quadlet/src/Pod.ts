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
import { mergeSections, renderPod, type SharedTypedProps } from "./internal/typed.ts";
import type { Providers } from "./Providers.ts";

export interface PodProps extends QuadletProps, SharedTypedProps {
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
 * `<name>-pod.service`. Containers join it with `Pod=<name>.pod`, share its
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

export const PodProvider = () =>
  Provider.effect(
    Pod,
    Effect.gen(function* () {
      const lifecycle = yield* makeLifecycle<PodProps>({
        kind: "pod",
        specOf: (props, name) => ({
          kind: "pod",
          name,
          body: mergeSections(renderPod(props), props.pod),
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

      return Pod.Provider.of({
        stables: ["path", "name", "unitName", "scope", "ref"],
        ...lifecycle,
      });
    }),
  );
