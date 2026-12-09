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

export interface PodProps extends QuadletProps {
  /**
   * Keys of the `[Pod]` section, such as `PublishPort`, `Network` and `Volume`.
   * Ports published here are shared by every container in the pod.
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
  Providers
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
 *   name: "app",
 *   pod: { PublishPort: "8080:80" },
 * });
 * const web = yield* Quadlet.Container("Web", {
 *   name: "app-web",
 *   image: "docker.io/library/nginx:1",
 *   container: { Pod: pod.ref },
 * });
 * const cache = yield* Quadlet.Container("Cache", {
 *   name: "app-cache",
 *   image: "docker.io/library/redis:7",
 *   container: { Pod: pod.ref },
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
        specOf: (props) => ({
          kind: "pod",
          name: props.name,
          body: props.pod ?? {},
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
        list: () => Effect.succeed([]),
        stables: ["path", "name", "unitName", "scope", "ref"],
        ...lifecycle,
      });
    }),
  );
