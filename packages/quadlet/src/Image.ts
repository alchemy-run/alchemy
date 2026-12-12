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
import { authFileOf, makeStaged, stageDirOf, type RegistryAuth } from "./internal/stage.ts";
import { mergeSections, renderPull, type TypedPullProps } from "./internal/typed.ts";
import type { Providers } from "./Providers.ts";

/** When Podman contacts the registry: the values of `Pull=`. */
export type PullPolicy = "always" | "missing" | "never" | "newer";

export interface ImageProps extends QuadletProps, TypedPullProps {
  /**
   * The image to pull, fully qualified (`docker.io/library/nginx:1`). A tag is
   * resolved once on the host, when it is first pulled: pin a digest
   * (`image@sha256:…`) to control what runs.
   */
  image: string;
  /**
   * When to contact the registry, rendered as `Policy=`.
   * @default "always"
   */
  pull?: PullPolicy;
  /**
   * A local name for the image, rendered as `ImageTag=`. A container that
   * names this file as its image resolves to the tag instead of `image`.
   */
  tag?: string;
  /** Verify the registry's TLS certificate. @default true */
  tlsVerify?: boolean;
  /** Pull the image for this architecture, such as `arm64`. @default the host's */
  arch?: string;
  /** Pull the image for this operating system. @default the host's */
  os?: string;
  /** Pull the image for this variant, such as `v8`. */
  variant?: string;
  /** Pull every tag of the repository. */
  allTags?: boolean;
  /** Times to retry a failed pull. */
  retry?: number;
  /** Delay between retries, such as `10s`. */
  retryDelay?: string;
  /**
   * Registry credentials for the pull. They are written to a `0600` `auth.json`
   * beside the unit and passed as `AuthFile=`, so they never reach the unit file.
   * Wins over `authFile`.
   */
  auth?: RegistryAuth;
  /**
   * Path, on the host, of a registry credentials file (`auth.json`) for the pull.
   * Use it when the credentials already live on the host.
   */
  authFile?: string;
  /** Directory, on the host, of registry certificates. */
  certDir?: string;
  /**
   * Further keys of the `[Image]` section, for anything the typed props do not
   * cover. A key set here replaces the typed one of the same name, whole.
   */
  options?: QuadletSection;
}

export interface Image extends Resource<
  "Quadlet.Image",
  ImageProps,
  QuadletAttributes,
  never,
  Providers,
  QuadletLookup
> {}

/**
 * A Podman image pulled by systemd: an `.image` file that Quadlet turns into a
 * `<name>-image.service`, a oneshot that pulls the image if the host lacks it.
 *
 * A container that names the file as its image, `Image=<name>.image`, starts
 * after the pull and runs the image it fetched. That keeps a long pull out of
 * the container's own start timeout and lets one pull serve several containers.
 *
 * Destroying the resource leaves the pulled image in Podman's store: other
 * containers may use it, and the next pull is free. Remove it with
 * `podman image rm`.
 *
 * ### Pulling an image
 * **Example:** Pull once, run in two containers
 * ```typescript
 * const image = yield* Quadlet.Image("Nginx", {
 *   image: "docker.io/library/nginx:1",
 * });
 * const a = yield* Quadlet.Container("A", { image: image.ref });
 * const b = yield* Quadlet.Container("B", { image: image.ref });
 * ```
 *
 * ### Private registries
 * **Example:** Pull with credentials Alchemy stages on the host
 * ```typescript
 * const image = yield* Quadlet.Image("Api", {
 *   image: "ghcr.io/acme/api@sha256:0123456789abcdef",
 *   auth: {
 *     registry: "ghcr.io",
 *     username: "deploy",
 *     password: Redacted.make(token),
 *   },
 * });
 * ```
 *
 * **Example:** Pull with a credentials file already on the host
 * ```typescript
 * const image = yield* Quadlet.Image("Api", {
 *   image: "ghcr.io/acme/api@sha256:0123456789abcdef",
 *   authFile: "/etc/containers/ghcr-auth.json",
 * });
 * ```
 *
 * @resource
 * @product Image
 */
export const Image = Resource<Image>("Quadlet.Image");

export const ImageProvider = () =>
  Provider.effect(
    Image,
    Effect.gen(function* () {
      const lifecycle = yield* makeLifecycle<ImageProps>({
        kind: "image",
        prepare: (props, name, transport) => {
          const auth = props.auth;
          return auth === undefined
            ? Effect.succeed(undefined)
            : Effect.gen(function* () {
                const dir = yield* stageDirOf(transport, props.scope ?? "system", "image", name);
                return yield* makeStaged(dir, [yield* authFileOf(auth)]);
              });
        },
        specOf: (props, name, staged) => ({
          kind: "image",
          name,
          inputs: staged?.hash,
          body: mergeSections(
            {
              ...(props.pull ? { Policy: props.pull } : {}),
              ...(props.tag ? { ImageTag: props.tag } : {}),
              ...(props.tlsVerify === undefined ? {} : { TLSVerify: String(props.tlsVerify) }),
              ...(props.arch ? { Arch: props.arch } : {}),
              ...(props.os ? { OS: props.os } : {}),
              ...(props.variant ? { Variant: props.variant } : {}),
              ...(props.allTags ? { AllTags: "true" } : {}),
              ...(props.retry === undefined ? {} : { Retry: String(props.retry) }),
              ...(props.retryDelay ? { RetryDelay: props.retryDelay } : {}),
              ...(staged
                ? { AuthFile: `${staged.dir}/auth.json` }
                : props.authFile
                  ? { AuthFile: props.authFile }
                  : {}),
              ...(props.certDir ? { CertDir: props.certDir } : {}),
              ...renderPull(props),
            },
            props.options,
          ),
          first: ["Image", props.image],
          unit: props.unit,
          service: props.service,
          install: false,
          scope: props.scope ?? "system",
        }),
        mode: "object",
        running: () => true,
        restartOnChange: true,
        onSectionChange: "update",
      });

      return Image.Provider.of({
        stables: ["path", "name", "unitName", "scope", "ref"],
        ...lifecycle,
      });
    }),
  );
