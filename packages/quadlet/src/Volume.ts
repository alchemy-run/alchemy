import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import {
  makeLifecycle,
  QuadletPropsError,
  type FileSpec,
  type QuadletAttributes,
  type QuadletLookup,
  type QuadletProps,
  type QuadletSection,
} from "./internal/quadlet.ts";
import { mergeSections, renderVolume, type TypedVolumeProps } from "./internal/typed.ts";
import type { Providers } from "./Providers.ts";

export interface VolumeProps extends QuadletProps, TypedVolumeProps {
  /**
   * Further keys of the `[Volume]` section, for anything the typed props do
   * not cover. A key set here replaces the typed one of the same name, whole.
   * Changing any of them, or any typed prop, fails the plan: see {@link Volume}.
   */
  volume?: QuadletSection;
}

export interface Volume extends Resource<
  "Quadlet.Volume",
  VolumeProps,
  QuadletAttributes,
  never,
  Providers,
  QuadletLookup
> {}

/**
 * A Podman named volume created by systemd: a `.volume` file that Quadlet
 * turns into a `<name>-volume.service`. Containers mount it with
 * `Volume=<name>.volume:/path`, which also orders them after it.
 *
 * Quadlet creates the volume with `--ignore`, so a change to its options
 * cannot be applied to the volume that exists, and replacing it would delete
 * its data. Such a change fails the plan with `QuadletVolumeChangeError`:
 * rename the volume (or set `VolumeName=`) to get a new one. Destroying the
 * resource removes the volume and its data, and fails while a container still
 * uses it.
 *
 * ### Creating a volume
 * **Example:** A volume mounted by a container
 * ```typescript
 * const data = yield* Quadlet.Volume("Data", { name: "pg-data" });
 * const db = yield* Quadlet.Container("Postgres", {
 *   name: "postgres",
 *   image: "docker.io/library/postgres:17",
 *   volumes: [{ source: data, target: "/var/lib/postgresql/data" }],
 * });
 * ```
 *
 * **Example:** A volume mounted from a device, with an owner
 * ```typescript
 * const scratch = yield* Quadlet.Volume("Scratch", {
 *   name: "scratch",
 *   driver: "local",
 *   type: "tmpfs",
 *   device: "tmpfs",
 *   mountOptions: "size=64m",
 *   uid: 1000,
 *   labels: { purpose: "cache" },
 * });
 * ```
 *
 * @resource
 * @product Volume
 */
export const Volume = Resource<Volume>("Quadlet.Volume");

const specOf = (props: VolumeProps, name: string): FileSpec => ({
  kind: "volume",
  name,
  body: mergeSections(renderVolume(props), props.volume),
  unit: props.unit,
  service: props.service,
  install: false,
  scope: props.scope ?? "system",
});

export const VolumeProvider = () =>
  Provider.effect(
    Volume,
    Effect.gen(function* () {
      const lifecycle = yield* makeLifecycle<VolumeProps>({
        kind: "volume",
        // Quadlet resolves `Image=<name>.image` to the unit that pulled it, but has no such rule for `.build`.
        validate: (props, name) =>
          props.image !== undefined &&
          (typeof props.image === "string" ? props.image : props.image.ref).endsWith(".build")
            ? new QuadletPropsError({
                resource: name,
                message:
                  "A volume's 'image' cannot be a Quadlet.Build: Quadlet only resolves '.image' units. Run the build into a tag and pull it with a Quadlet.Image, or name the tag.",
              })
            : undefined,
        specOf,
        mode: "object",
        running: () => true,
        restartOnChange: false,
        onSectionChange: "refuse",
      });

      return Volume.Provider.of({
        stables: ["path", "name", "unitName", "scope", "ref"],
        ...lifecycle,
      });
    }),
  );
