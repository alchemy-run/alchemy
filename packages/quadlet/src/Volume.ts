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

export interface VolumeProps extends QuadletProps {
  /**
   * Keys of the `[Volume]` section, such as `Driver`, `Label` and `Options`.
   * Changing them fails the plan: see {@link Volume}.
   */
  volume?: QuadletSection;
}

export interface Volume extends Resource<
  "Quadlet.Volume",
  VolumeProps,
  QuadletAttributes,
  never,
  Providers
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
 *   container: {
 *     Volume: [Output.interpolate`${data.ref}:/var/lib/postgresql/data`],
 *   },
 * });
 * ```
 *
 * @resource
 * @product Volume
 */
export const Volume = Resource<Volume>("Quadlet.Volume");

export const VolumeProvider = () =>
  Provider.effect(
    Volume,
    Effect.gen(function* () {
      const lifecycle = yield* makeLifecycle<VolumeProps>({
        kind: "volume",
        specOf: (props) => ({
          kind: "volume",
          name: props.name,
          body: props.volume ?? {},
          unit: props.unit,
          service: props.service,
          install: false,
          scope: props.scope ?? "system",
        }),
        mode: "object",
        running: () => true,
        restartOnChange: false,
        onSectionChange: "refuse",
      });

      return Volume.Provider.of({
        list: () => Effect.succeed([]),
        stables: ["path", "name", "unitName", "scope", "ref"],
        ...lifecycle,
      });
    }),
  );
