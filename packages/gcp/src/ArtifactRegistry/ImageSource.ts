import {
  makeContainerBootstrap,
  resolveContainerRuntime,
  type ContainerRuntime,
  type ContainerRuntimeSettings,
} from "@alchemy.run/docker/ContainerRuntime";
import type { InlineDockerfile } from "@alchemy.run/docker/Dockerfile";
import {
  isNodeProgram,
  makeContainerImageSource,
  type DockerfileBuild,
  type ImageSourceLike as SharedImageSourceLike,
} from "@alchemy.run/docker/ImageSource";
/**
 * INTERNAL — the Artifact Registry target for the shared container
 * image-source machinery (`@alchemy.run/docker/ImageSource`), used by Cloud
 * Run (`GCP.Run.*`) and GKE workloads. Not exported from the GCP barrel or
 * `ArtifactRegistry/index.ts`.
 *
 * Mirrors `AWS/ECR/ImageSource.ts`: every source lands in an auto-created,
 * per-workload Docker repository the platform pulls from.
 */
import * as artifactregistry from "@distilled.cloud/gcp/artifactregistry_v1";
import type * as Bundle from "alchemy/Bundle/Bundle";
import type { PackageInstall } from "alchemy/Bundle/InstalledPackages";
import { tagRecord } from "alchemy/Tags";
import type { ExtraFile } from "alchemy/Util/extraFiles";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import { Credentials } from "../Credentials.ts";
import { GcpEnvironment } from "../Environment.ts";
import { serviceAccountHostBundle } from "../GCPBindings.ts";
import { makeGcpBootstrap } from "../HostRuntime.ts";
import { createInternalLabels, hasAlchemyLabels, toLabels } from "../Labels.ts";
import { waitForDeleteOperation, waitForOperation } from "./internal.ts";

/**
 * The image-source fields of a GCP workload's props. As the shared shape,
 * except `install` names the packages `npm install`ed into an unbundled Node
 * program's image (the shared shape calls them `packages`).
 */
export interface ImageSourceLike {
  main?: string;
  /** Runtime of a bundled `main` (see `@alchemy.run/docker` `BundledImageSource.runtime`). */
  runtime?: ContainerRuntime;
  handler?: string;
  /** Bundler config for `main`; Docker build args and secrets for `context`. */
  build?: Bundle.BundleConfig & DockerfileBuild;
  context?: string;
  dockerfile?: string | InlineDockerfile;
  image?: string;
  /**
   * Host files baked into the image next to `main`. With an external
   * (`isExternal`) `main`, this selects the unbundled Node program mode:
   * `main` is copied as-is and run by `node` (website serve entries).
   */
  extraFiles?: ReadonlyArray<ExtraFile>;
  /** Packages `npm install`ed into the Node program image. */
  install?: PackageInstall;
}

export interface ResolvedImage {
  imageUri: string;
  repositoryName: string;
  repositoryUri: string;
  codeHash: string;
}

export interface ArtifactRegistryResolveOptions {
  /** Logical resource id — keys the stable build-context directory. */
  id: string;
  source: ImageSourceLike;
  /** Repository id inside the location. Created on first use. */
  repositoryName: string;
  /** Known repository URI (from prior Attributes). */
  repositoryUri?: string;
  /** Artifact Registry location (`us-central1`, …). */
  location: string;
  tags?: Record<string, string>;
  platform?: string;
  port?: number;
  isExternal?: boolean;
  bootstrap: (importPath: string) => string;
  runtime?: ContainerRuntimeSettings;
  session: { note: (message: string) => Effect.Effect<void> };
}

/** Base image for unbundled Node programs (website serve entries). */
const NODE_PROGRAM_BASE_IMAGE = "node:26-slim";

/** Export conditions GCP has always bundled Bun programs with. */
const GCP_BUN_CONDITIONS = ["bun", "import", "module", "default"];

const IMAGE_NAME = "app";

const resourceName = (project: string, location: string, repositoryId: string) =>
  `projects/${project}/locations/${location}/repositories/${repositoryId}`;

const dockerRepositoryUri = (project: string, location: string, repositoryId: string) =>
  `${location}-docker.pkg.dev/${project}/${repositoryId}/${IMAGE_NAME}`;

const tagResourceName = (project: string, location: string, repositoryId: string, tag: string) =>
  `${resourceName(project, location, repositoryId)}/packages/${IMAGE_NAME}/tags/${tag}`;

const getArtifactRegistryCredentials = Effect.fn(function* (location: string) {
  const creds = yield* yield* Credentials;
  return {
    username: "oauth2accesstoken",
    password: creds.accessToken,
    server: `${location}-docker.pkg.dev`,
  };
});

/**
 * The shared image source for a GCP props bag: `install` becomes the shared
 * `packages`, a bundled program runs as its service account, and an
 * unbundled Node program defaults to {@link NODE_PROGRAM_BASE_IMAGE}.
 */
const toSharedSource = (
  source: ImageSourceLike,
  isExternal: boolean | undefined,
): SharedImageSourceLike => {
  const { install, ...rest } = source;
  const node = isNodeProgram(rest, isExternal);
  return {
    ...rest,
    packages: install,
    ...(node && source.image === undefined ? { image: NODE_PROGRAM_BASE_IMAGE } : {}),
    ...(source.main !== undefined && !node
      ? { build: { ...source.build, input: serviceAccountHostBundle(source.build?.input ?? {}) } }
      : {}),
  };
};

const gcpRuntime = (runtime: ContainerRuntimeSettings): ContainerRuntimeSettings =>
  runtime.preset === "bun" ? { ...runtime, conditions: GCP_BUN_CONDITIONS } : runtime;

/** Delete the Artifact Registry repository `name`; missing is success. */
const destroyImageRepository = Effect.fn(function* (name: string) {
  const operation = yield* artifactregistry
    .deleteProjectsLocationsRepositories({ name })
    .pipe(Effect.catchTag("NotFound", () => Effect.undefined));
  if (operation !== undefined) {
    yield* waitForDeleteOperation(operation);
  }
});

/**
 * Delete the image repository an Effect-native host built into on
 * reconcile (`{hostId}-src`, normalized by the host's `rfc1035`).
 *
 * Not gated on `output.codeHash`: an update that failed after creating the
 * repository leaves state without a hash. The repository is deleted only
 * when it carries this logical id's ownership labels, so a same-named
 * foreign repository is never touched.
 */
export const destroyHostImageRepository = Effect.fn(function* (
  id: string,
  output: {
    project: string;
    location: string;
  },
  repositoryId: string,
) {
  const name = resourceName(output.project, output.location, repositoryId);
  const repository = yield* artifactregistry
    .getProjectsLocationsRepositories({ name })
    .pipe(Effect.catchTag("NotFound", () => Effect.undefined));
  if (repository === undefined) return;
  if (!(yield* hasAlchemyLabels(id, tagRecord(repository.labels)))) return;
  yield* destroyImageRepository(name);
});

/**
 * Init-time constructor for the Artifact Registry image-source resolver: the
 * shared container image pipeline pushing into an auto-created repository.
 */
export const makeImageSource = Effect.gen(function* () {
  const images = yield* makeContainerImageSource;

  /**
   * Ensure the target repository exists. Idempotent: a lost create race
   * (`Conflict`) re-observes the repository.
   */
  const ensureRepository = Effect.fn(function* (options: {
    id: string;
    repositoryId: string;
    location: string;
    tags?: Record<string, string>;
  }) {
    const env = yield* GcpEnvironment.current;
    const name = resourceName(env.project, options.location, options.repositoryId);
    const uriOf = (registryUri: string | undefined) =>
      registryUri !== undefined && registryUri.length > 0
        ? `${registryUri.replace(/\/+$/, "")}/${IMAGE_NAME}`
        : dockerRepositoryUri(env.project, options.location, options.repositoryId);
    const existing = yield* artifactregistry
      .getProjectsLocationsRepositories({ name })
      .pipe(Effect.catchTag("NotFound", () => Effect.undefined));
    if (existing?.name) {
      return { name: existing.name, created: false, repositoryUri: uriOf(existing.registryUri) };
    }
    const created = yield* artifactregistry
      .createProjectsLocationsRepositories({
        format: "DOCKER",
        mode: "STANDARD_REPOSITORY",
        labels: { ...toLabels(options.tags), ...(yield* createInternalLabels(options.id)) },
        parent: `projects/${env.project}/locations/${options.location}`,
        repositoryId: options.repositoryId,
      })
      .pipe(Effect.catchTag("Conflict", () => Effect.undefined));
    if (created !== undefined) {
      yield* waitForOperation(created);
    }
    const observed = yield* artifactregistry.getProjectsLocationsRepositories({ name }).pipe(
      Effect.retry({
        while: (error) => error._tag === "NotFound",
        times: 8,
        schedule: Schedule.spaced("1 second"),
      }),
    );
    return {
      name: observed.name ?? name,
      // Created by THIS call (a lost create race reports Conflict).
      created: created !== undefined,
      repositoryUri: uriOf(observed.registryUri),
    };
  });

  const resolve = Effect.fn(function* (options: ArtifactRegistryResolveOptions) {
    const { id, repositoryName, location } = options;
    const env = yield* GcpEnvironment.current;
    const ensured = yield* ensureRepository({
      id,
      repositoryId: repositoryName,
      location,
      tags: options.tags,
    });
    const repositoryUri = options.repositoryUri ?? ensured.repositoryUri;
    const image = yield* images
      .resolve(
        {
          id,
          source: toSharedSource(options.source, options.isExternal),
          platform: options.platform,
          port: options.port,
          isExternal: options.isExternal,
          bootstrap: options.bootstrap,
          runtime: gcpRuntime(
            options.runtime ?? (yield* resolveContainerRuntime(options.source.runtime)),
          ),
          session: options.session,
        },
        {
          repositoryUri: Effect.succeed(repositoryUri),
          hasTag: (tag) =>
            artifactregistry
              .getProjectsLocationsRepositoriesPackagesTags({
                name: tagResourceName(env.project, location, repositoryName, tag),
              })
              .pipe(
                Effect.map(() => true),
                Effect.catchTag("NotFound", () => Effect.succeed(false)),
              ),
          credentials: getArtifactRegistryCredentials(location),
        },
      )
      .pipe(
        // A failed first build/push never reaches state, so destroy could
        // not find a repository created here. Remove it before surfacing
        // the error.
        Effect.onError(() =>
          ensured.created ? destroyImageRepository(ensured.name).pipe(Effect.ignore) : Effect.void,
        ),
      );
    return {
      imageUri: image.imageUri,
      repositoryName,
      repositoryUri: image.repositoryUri,
      codeHash: image.codeHash,
    } satisfies ResolvedImage;
  });

  const hash = Effect.fn(function* (options: {
    source: ImageSourceLike;
    platform?: string;
    port?: number;
    isExternal?: boolean;
    bootstrap: (importPath: string) => string;
    runtime?: ContainerRuntimeSettings;
  }) {
    return yield* images.hash({
      source: toSharedSource(options.source, options.isExternal),
      platform: options.platform,
      port: options.port,
      isExternal: options.isExternal,
      bootstrap: options.bootstrap,
      runtime: gcpRuntime(
        options.runtime ?? (yield* resolveContainerRuntime(options.source.runtime)),
      ),
    });
  });

  return {
    resolve,
    hash,
    destroyRepository: destroyImageRepository,
    resourceName,
  };
});

/** Pair Cloud Run's process entry with the runtime each source builds its image for. */
export const makeCloudRunImageSource = Effect.fnUntraced(function* (mode: "server" | "job") {
  const images = yield* makeImageSource;
  const bootstrap = (source: ImageSourceLike, runtime: ContainerRuntimeSettings) => {
    const handler = source.handler ?? "default";
    return runtime.preset === "bun"
      ? makeGcpBootstrap(mode === "server" ? "CloudRun" : "CloudRunJob", handler)
      : makeContainerBootstrap(
          runtime.platformModule,
          "@alchemy.run/gcp/Bootstrap/CloudRunProcess",
          handler,
          mode,
          { deferEntrypointImport: true },
        );
  };
  return {
    ...images,
    resolve: Effect.fnUntraced(function* (
      options: Omit<ArtifactRegistryResolveOptions, "bootstrap" | "runtime">,
    ) {
      const runtime = yield* resolveContainerRuntime(options.source.runtime);
      return yield* images.resolve({
        ...options,
        runtime,
        bootstrap: bootstrap(options.source, runtime),
      });
    }),
    hash: Effect.fnUntraced(function* (
      options: Omit<Parameters<typeof images.hash>[0], "bootstrap" | "runtime">,
    ) {
      const runtime = yield* resolveContainerRuntime(options.source.runtime);
      return yield* images.hash({
        ...options,
        runtime,
        bootstrap: bootstrap(options.source, runtime),
      });
    }),
  };
});

export type ImageSource = Effect.Success<typeof makeImageSource>;
