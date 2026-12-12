import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import type { RestartPolicy } from "./Container.ts";
import {
  makeLifecycle,
  type QuadletAttributes,
  type QuadletLookup,
  type QuadletProps,
  type QuadletSection,
} from "./internal/quadlet.ts";
import { makeStaged, stageDirOf, type StageFile } from "./internal/stage.ts";
import {
  mergeSections,
  renderInstall,
  renderKube,
  type QuadletInstall,
  type TypedKubeProps,
} from "./internal/typed.ts";
import type { Providers } from "./Providers.ts";

/** Kubernetes YAML: the text of a manifest, or an object that is written as JSON, which YAML reads. */
export type KubeManifest = string | object;

export interface KubeProps extends QuadletProps, TypedKubeProps {
  /**
   * The manifest `podman kube play` runs: Pod, Deployment, PersistentVolumeClaim
   * or Service documents. Give the YAML text, or an object that Alchemy writes
   * as JSON. Alchemy copies it to the host, so a change to it restarts the unit.
   */
  yaml: KubeManifest;
  /** ConfigMap manifests the play reads, such as `{ apiVersion: "v1", kind: "ConfigMap", … }`. */
  configMaps?: KubeManifest[];
  /** Update the images the manifest runs from their registries. */
  autoUpdate?: "registry" | "local";
  /**
   * Whether the unit starts at boot.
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
  /**
   * What systemd does when the play exits.
   * @default systemd's default: the unit is not restarted
   */
  restart?: RestartPolicy;
  /**
   * Further keys of the `[Kube]` section, for anything the typed props do not
   * cover, such as `SetWorkingDirectory`. A key set here replaces the typed
   * one of the same name, whole.
   */
  kube?: QuadletSection;
}

export interface Kube extends Resource<
  "Quadlet.Kube",
  KubeProps,
  QuadletAttributes,
  never,
  Providers,
  QuadletLookup
> {}

const encode = (manifest: KubeManifest) =>
  typeof manifest === "string" ? manifest : JSON.stringify(manifest, undefined, 2);

/**
 * Kubernetes YAML played by Podman and managed by systemd: a `.kube` file that
 * Quadlet turns into `<name>.service`, which runs `podman kube play` and
 * `podman kube down` on stop.
 *
 * Alchemy copies the manifest to the host beside the unit, so the file always
 * reads what the stack declares. Changing the manifest rewrites the unit and
 * restarts it: the old pod is removed and the new one played. The pods and
 * containers a play creates are named by the manifest, not by Quadlet.
 *
 * ### Playing a manifest
 * **Example:** A pod from an object
 * ```typescript
 * const web = yield* Quadlet.Kube("Web", {
 *   yaml: {
 *     apiVersion: "v1",
 *     kind: "Pod",
 *     metadata: { name: "web" },
 *     spec: {
 *       containers: [
 *         {
 *           name: "nginx",
 *           image: "docker.io/library/nginx:1.27",
 *           ports: [{ containerPort: 80, hostPort: 8080 }],
 *         },
 *       ],
 *     },
 *   },
 * });
 * ```
 *
 * **Example:** YAML text with a ConfigMap
 * ```typescript
 * const web = yield* Quadlet.Kube("Web", {
 *   yaml: webYaml, // the text of ./web.yaml
 *   configMaps: [{ apiVersion: "v1", kind: "ConfigMap", metadata: { name: "web" }, data: { mode: "prod" } }],
 *   ports: [{ external: 8080, internal: 80 }],
 * });
 * ```
 *
 * @resource
 * @product Kube
 */
export const Kube = Resource<Kube>("Quadlet.Kube");

export const KubeProvider = () =>
  Provider.effect(
    Kube,
    Effect.gen(function* () {
      const lifecycle = yield* makeLifecycle<KubeProps>({
        kind: "kube",
        prepare: (props, name, transport) =>
          Effect.gen(function* () {
            const dir = yield* stageDirOf(transport, props.scope ?? "system", "kube", name);
            const files = yield* Effect.sync(() => {
              const file = (path: string, manifest: KubeManifest): StageFile => ({
                path,
                mode: 0o644,
                bytes: new TextEncoder().encode(encode(manifest)),
              });
              return [
                file("play.yaml", props.yaml),
                ...(props.configMaps ?? []).map((map, index) =>
                  file(`configmap-${index}.yaml`, map),
                ),
              ];
            });
            return yield* makeStaged(dir, files);
          }),
        specOf: (props, name, staged) => ({
          kind: "kube",
          name,
          inputs: staged?.hash,
          body: mergeSections(
            {
              ...(staged ? { Yaml: `${staged.dir}/play.yaml` } : {}),
              ...(staged && props.configMaps?.length
                ? {
                    ConfigMap: props.configMaps.map(
                      (_, index) => `${staged.dir}/configmap-${index}.yaml`,
                    ),
                  }
                : {}),
              ...renderKube(props),
              ...(props.autoUpdate ? { AutoUpdate: props.autoUpdate } : {}),
            },
            props.kube,
          ),
          unit: props.unit,
          // A play that pulls its images inside its own start would hit systemd's 90s default.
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

      return Kube.Provider.of({
        stables: ["path", "name", "unitName", "scope", "ref"],
        ...lifecycle,
      });
    }),
  );
