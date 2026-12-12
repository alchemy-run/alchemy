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

export interface ArtifactProps extends QuadletProps, TypedPullProps {
  /**
   * The OCI artifact to pull, fully qualified (`ghcr.io/acme/config:1`). A tag
   * is resolved once on the host: pin a digest (`@sha256:…`) to control what
   * is fetched.
   */
  artifact: string;
  /** Verify the registry's TLS certificate. @default true */
  tlsVerify?: boolean;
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
  /** Suppress the pull's output. */
  quiet?: boolean;
  /**
   * Further keys of the `[Artifact]` section, for anything the typed props do
   * not cover. A key set here replaces the typed one of the same name, whole.
   */
  options?: QuadletSection;
}

export interface Artifact extends Resource<
  "Quadlet.Artifact",
  ArtifactProps,
  QuadletAttributes,
  never,
  Providers,
  QuadletLookup
> {}

/**
 * An OCI artifact pulled by systemd: an `.artifact` file that Quadlet turns
 * into a `<name>-artifact.service`, a oneshot that pulls the artifact if the
 * host lacks it. Artifacts are registry content that is not an image, such as
 * configuration bundles, models or signatures.
 *
 * Podman marks Quadlet's `.artifact` files experimental, and they need a Podman
 * that ships them (5.7 or newer). On an older host the generator drops the
 * file and the deploy fails with the unit that did not appear.
 *
 * Destroying the resource leaves the pulled artifact in Podman's store.
 * Remove it with `podman artifact rm`.
 *
 * ### Pulling an artifact
 * **Example:** Pull a configuration bundle
 * ```typescript
 * const config = yield* Quadlet.Artifact("Config", {
 *   artifact: "ghcr.io/acme/config@sha256:0123456789abcdef",
 * });
 * ```
 *
 * **Example:** Pull from a private registry
 * ```typescript
 * const config = yield* Quadlet.Artifact("Config", {
 *   artifact: "ghcr.io/acme/config@sha256:0123456789abcdef",
 *   auth: { registry: "ghcr.io", username: "deploy", password: Redacted.make(token) },
 * });
 * ```
 *
 * @resource
 * @product Artifact
 */
export const Artifact = Resource<Artifact>("Quadlet.Artifact");

export const ArtifactProvider = () =>
  Provider.effect(
    Artifact,
    Effect.gen(function* () {
      const lifecycle = yield* makeLifecycle<ArtifactProps>({
        kind: "artifact",
        prepare: (props, name, transport) => {
          const auth = props.auth;
          return auth === undefined
            ? Effect.succeed(undefined)
            : Effect.gen(function* () {
                const dir = yield* stageDirOf(transport, props.scope ?? "system", "artifact", name);
                return yield* makeStaged(dir, [yield* authFileOf(auth)]);
              });
        },
        specOf: (props, name, staged) => ({
          kind: "artifact",
          name,
          inputs: staged?.hash,
          body: mergeSections(
            {
              ...(props.tlsVerify === undefined ? {} : { TLSVerify: String(props.tlsVerify) }),
              ...(props.retry === undefined ? {} : { Retry: String(props.retry) }),
              ...(props.retryDelay ? { RetryDelay: props.retryDelay } : {}),
              ...(staged
                ? { AuthFile: `${staged.dir}/auth.json` }
                : props.authFile
                  ? { AuthFile: props.authFile }
                  : {}),
              ...(props.certDir ? { CertDir: props.certDir } : {}),
              ...(props.quiet ? { Quiet: "true" } : {}),
              ...renderPull(props),
            },
            props.options,
          ),
          first: ["Artifact", props.artifact],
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

      return Artifact.Provider.of({
        stables: ["path", "name", "unitName", "scope", "ref"],
        ...lifecycle,
      });
    }),
  );
