import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import type { PullPolicy } from "./Image.ts";
import {
  makeLifecycle,
  type QuadletAttributes,
  type QuadletLookup,
  type QuadletProps,
  type QuadletSection,
} from "./internal/quadlet.ts";
import {
  authFileOf,
  makeStaged,
  readBuildSource,
  stageDirOf,
  type BuildSource,
  type RegistryAuth,
  type StageFile,
} from "./internal/stage.ts";
import { assignments, mergeSections } from "./internal/typed.ts";
import type { Providers } from "./Providers.ts";

export interface BuildProps extends QuadletProps, BuildSource {
  /**
   * Tag of the image the build produces, rendered as `ImageTag=`.
   * @default `localhost/<name>:latest`
   */
  tag?: string;
  /** Build arguments, as `--build-arg`. */
  buildArgs?: Record<string, string>;
  /** Build only this stage of a multi-stage Dockerfile. */
  target?: string;
  /** When to contact the registry for base images. @default "missing" */
  pull?: PullPolicy;
  /** Build for this architecture, such as `arm64`. @default the host's */
  arch?: string;
  /** Build for this operating system. @default the host's */
  os?: string;
  /** Build for this variant, such as `v8`. */
  variant?: string;
  /** Labels on the image. */
  labels?: Record<string, string>;
  /**
   * Registry credentials for pulling base images. They are written to a `0600`
   * `auth.json` beside the unit and passed as `AuthFile=`, so they never reach
   * the unit file.
   */
  auth?: RegistryAuth;
  /**
   * Further keys of the `[Build]` section, for anything the typed props do not
   * cover. A key set here replaces the typed one of the same name, whole.
   */
  build?: QuadletSection;
}

export interface Build extends Resource<
  "Quadlet.Build",
  BuildProps,
  QuadletAttributes,
  never,
  Providers,
  QuadletLookup
> {}

/**
 * A container image built on the host by systemd: a `.build` file that Quadlet
 * turns into a `<name>-build.service`, a oneshot that runs `podman build`.
 *
 * `context` and `dockerfile` work as on `Docker.Image`: `context` is a
 * directory relative to where the deploy runs (default `.`), and `dockerfile`
 * is a path relative to the same place, or inline content built in an empty
 * context. Alchemy copies the context to the host, honoring `.dockerignore`,
 * and builds there, so no registry is involved and the image never leaves the
 * machine. A container that names the file as its image,
 * `Image=<name>.build`, starts after the build and runs the tag it produced.
 *
 * A change to any file the build reads rebuilds the image and restarts the
 * containers that run it. Symbolic links in the context are not sent. Build
 * secrets and credentials never enter the unit file or the image: pass base
 * image credentials as `auth`.
 *
 * Destroying the resource leaves the built image in Podman's store.
 *
 * ### Building from a Dockerfile
 * **Example:** Build a directory and run it
 * ```typescript
 * const build = yield* Quadlet.Build("Api", { context: "./api" });
 * const api = yield* Quadlet.Container("Api", { image: build.ref });
 * ```
 *
 * **Example:** A Dockerfile outside the context, with a build argument and target
 * ```typescript
 * const build = yield* Quadlet.Build("Api", {
 *   context: "./api",
 *   dockerfile: "./docker/Dockerfile.prod",
 *   buildArgs: { NODE_ENV: "production" },
 *   target: "runtime",
 * });
 * ```
 *
 * **Example:** An inline Dockerfile
 * ```typescript
 * const build = yield* Quadlet.Build("Tools", {
 *   dockerfile: { content: "FROM docker.io/library/alpine:3\nRUN apk add --no-cache curl\n" },
 * });
 * ```
 *
 * ### Private base images
 * **Example:** Pull the base image with credentials
 * ```typescript
 * const build = yield* Quadlet.Build("Api", {
 *   context: "./api",
 *   auth: { registry: "ghcr.io", username: "deploy", password: Redacted.make(token) },
 * });
 * ```
 *
 * @resource
 * @product Build
 */
export const Build = Resource<Build>("Quadlet.Build");

export const BuildProvider = () =>
  Provider.effect(
    Build,
    Effect.gen(function* () {
      const lifecycle = yield* makeLifecycle<BuildProps>({
        kind: "build",
        prepare: (props, name, transport) =>
          Effect.gen(function* () {
            const source = yield* readBuildSource(props);
            const dir = yield* stageDirOf(transport, props.scope ?? "system", "build", name);
            const files: StageFile[] = [
              { path: "context", mode: 0o755, bytes: undefined },
              ...source.files.map((file) => ({ ...file, path: `context/${file.path}` })),
              { path: "Dockerfile", mode: 0o644, bytes: source.dockerfile },
              ...(props.auth ? [yield* authFileOf(props.auth)] : []),
            ];
            return yield* makeStaged(dir, files);
          }),
        specOf: (props, name, staged) => ({
          kind: "build",
          name,
          inputs: staged?.hash,
          first: ["ImageTag", props.tag ?? `localhost/${name}:latest`],
          body: mergeSections(
            {
              ...(staged
                ? { File: `${staged.dir}/Dockerfile`, SetWorkingDirectory: `${staged.dir}/context` }
                : {}),
              ...(props.auth && staged ? { AuthFile: `${staged.dir}/auth.json` } : {}),
              ...(props.buildArgs && Object.keys(props.buildArgs).length > 0
                ? { BuildArg: assignments(props.buildArgs) }
                : {}),
              ...(props.target ? { Target: props.target } : {}),
              ...(props.pull ? { Pull: props.pull } : {}),
              ...(props.arch ? { Arch: props.arch } : {}),
              ...(props.os ? { OS: props.os } : {}),
              ...(props.variant ? { Variant: props.variant } : {}),
              ...(props.labels && Object.keys(props.labels).length > 0
                ? { Label: assignments(props.labels) }
                : {}),
            },
            props.build,
          ),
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

      return Build.Provider.of({
        stables: ["path", "name", "unitName", "scope", "ref"],
        ...lifecycle,
      });
    }),
  );
