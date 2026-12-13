import { AlchemyContext } from "alchemy/AlchemyContext";
import type { MemoOptions } from "alchemy/Command/Memo";
import * as Namespace from "alchemy/Namespace";
import * as Output from "alchemy/Output";
import { ProviderModePolicy } from "alchemy/ProviderMode";
import { isResource } from "alchemy/Resource";
import type { ExtraFile } from "alchemy/Util/extraFiles";
import { initialCwd } from "alchemy/Util/Node";
import {
  staticConfigFromAssets,
  type WebsiteAssetsProps,
  type WebsiteNotFoundHandling,
} from "alchemy/Website/assets";
import { packSiteExtraFiles } from "alchemy/Website/packExtraFiles";
import {
  Server as FrameworkServer,
  type ServerDevProps,
  withSiteRoute,
} from "alchemy/Website/Server";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import {
  Service,
  type ContainerSpec,
  type ResourceRequirements,
  type RevisionScaling,
  type RevisionTemplate,
  type ServiceProps,
} from "../Run/Service.ts";

export type { ServerDevProps, WebsiteAssetsProps, WebsiteNotFoundHandling };
export { staticConfigFromAssets };

/** Port the Node serve entry listens on (Cloud Run injects `PORT`). */
export const WEBSITE_PORT = 8080;

/** Process environment value for a hosted website. */
export type WebsiteEnvValue =
  | string
  | Redacted.Redacted<string>
  | Output.Output<string | undefined>;

/**
 * Cloud Run service props shared by every GCP website composite (framework
 * sites and `StaticSite`).
 *
 * Extends `GCP.Run.ServiceProps` (omitting keys managed by the website build
 * and serve entry — `isExternal`, `main`, `handler`, `runtime`, `port`,
 * `build`, `extraFiles` — plus `env` and `scaling`, which websites type
 * separately) and keeps website-level shorthands (`public`, `scaling`,
 * `resources`, `timeout`, `maxInstanceRequestConcurrency`, `serviceAccount`,
 * `tags`).
 */
export interface WebsiteServiceProps extends Omit<
  ServiceProps,
  | "isExternal"
  | "main"
  | "handler"
  | "runtime"
  | "port"
  | "build"
  | "extraFiles"
  | "env"
  | "scaling"
> {
  /**
   * Allow unauthenticated requests. `true` disables Cloud Run's invoker IAM
   * check (`invokerIamDisabled: true`) so anyone can load the site; `false`
   * requires a Google-signed identity token on every request. Overridden by
   * an explicit `invokerIamDisabled`.
   * @default true
   */
  public?: boolean;
  /**
   * Revision scaling shorthand for `template.scaling`. Set
   * `minInstanceCount: 1` to avoid cold starts. Merged beneath
   * `template.scaling` when both are set.
   */
  scaling?: RevisionScaling;
  /**
   * CPU / memory shorthand for the server container
   * (`template.containers[0].resources`), e.g.
   * `{ limits: { cpu: "1", memory: "1Gi" } }`. Merged beneath
   * `template.containers[0].resources` when both are set.
   * @default Cloud Run's default (1 vCPU, 512Mi)
   */
  resources?: ResourceRequirements;
  /**
   * Request timeout shorthand for `template.timeout` (e.g. `"60s"`).
   * Overridden by `template.timeout` when both are set.
   * @default "300s"
   */
  timeout?: string;
  /**
   * Max concurrent requests per instance shorthand for
   * `template.maxInstanceRequestConcurrency`. Overridden by
   * `template.maxInstanceRequestConcurrency` when both are set.
   * @default 80
   */
  maxInstanceRequestConcurrency?: number;
  /**
   * Runtime service account email shorthand for `template.serviceAccount`.
   * When omitted, Alchemy mints a dedicated service account with no roles
   * (deleted on destroy). Overridden by `template.serviceAccount` when both
   * are set.
   */
  serviceAccount?: string;
  /**
   * User labels applied to the Cloud Run service (alias for `labels`).
   * Merged beneath `labels` when both are set; Alchemy ownership labels are
   * merged in automatically.
   */
  tags?: Record<string, string>;
}

type WebsiteServiceShorthands =
  | "public"
  | "scaling"
  | "resources"
  | "timeout"
  | "maxInstanceRequestConcurrency"
  | "serviceAccount"
  | "tags";

type ForwardedServiceProps = Omit<WebsiteServiceProps, WebsiteServiceShorthands>;
type Complete<T> = Record<keyof T, unknown> & T;

/**
 * Props shared by every GCP framework website composite.
 */
export interface FrameworkSiteProps extends WebsiteServiceProps {
  /**
   * Project root directory (the directory containing `package.json`).
   * @default "."
   */
  rootDir?: string;
  /**
   * Controls which files are hashed to decide whether the build re-runs.
   * @default true
   */
  memo?: MemoOptions | boolean;
  /**
   * Process environment for the hosted server (Cloud Run container env
   * vars). Accepts `Output`s (e.g. `VITE_API_URL: api.uri`). A `Redacted`
   * value is kept out of the revision: it goes into a Secret Manager
   * secret of the service's own, which the container reads through
   * `secretKeyRef`.
   */
  env?: Record<string, WebsiteEnvValue>;
  /**
   * Static-asset routing (`notFoundHandling`, `htmlHandling`). Client
   * files are baked into the container image and served by the Node
   * server.
   */
  assets?: WebsiteAssetsProps;
  /**
   * Options for the local dev server that runs this site under
   * `alchemy dev`.
   */
  dev?: ServerDevProps;
}

/** Per-framework wiring for {@link makeFrameworkSite}. */
export interface FrameworkSiteConfig {
  /** The framework's default JS runtime for its dev server; `dev.runtime` overrides it. @default the engine's runtime */
  runtime?: "node" | "bun";
  /** Display name used in error messages (e.g. `"SvelteKit"`). */
  name: string;
  /** Framework-integration module specifier. */
  framework: string;
  /** Node deploy-target module specifier. */
  target: string;
  /**
   * Framework-specific build options forwarded to the integration (e.g.
   * `{ kit }`, `{ nuxt }`, `{ astro }`). Must be JSON-serializable.
   */
  options?: Record<string, unknown> | undefined;
  /**
   * Assets-only routing hints (Vite SPA fallback). Accepted for parity
   * with the other providers; the Node serve entry handles routing.
   */
  static?: { spa?: boolean; errorPage?: string } | undefined;
  /**
   * Vocs/Waku: serve `about/index.html` at `/about`.
   * @default "none"
   */
  htmlHandling?: "none" | "drop-trailing-slash";
  /**
   * Packages installed into the image with `npm install` instead of
   * bundling (Next.js needs `next`).
   */
  install?: string[] | undefined;
  /**
   * Ship `.next`, `public/`, and `next.config.*` from the app root instead
   * of the build's dist directory (Next.js).
   */
  skipClientAssets?: boolean | undefined;
}

export interface FrameworkSite {
  /**
   * Public site URL. Local framework URL under `alchemy dev`; the Cloud
   * Run service URL (`https://{service}-{hash}.{region}.run.app`) on
   * deploy.
   */
  url: string | Output.Output<string | undefined> | undefined;
  /** Hosting Cloud Run service. `undefined` during `alchemy dev`. */
  service: Service | undefined;
}

export class FrameworkSiteError extends Data.TaggedError("FrameworkSiteError")<{
  readonly framework: string;
  readonly message: string;
  readonly cause?: unknown;
}> {}

/** Unwrap `Redacted` values for the local build and dev server's process env. */
export const websiteEnv = (
  env: Record<string, WebsiteEnvValue> | undefined,
): Record<string, string | Output.Output<string | undefined>> | undefined => {
  if (env === undefined) return undefined;
  return Object.fromEntries(
    Object.entries(env).map(([key, value]) => [
      key,
      Redacted.isRedacted(value) ? Redacted.value(value) : value,
    ]),
  );
};

const mergeLabels = (
  tags: Record<string, string> | undefined,
  labels: Record<string, string> | undefined,
): Record<string, string> | undefined => {
  if (tags === undefined) return labels;
  if (labels === undefined) return tags;
  return { ...tags, ...labels };
};

const mergeResources = (
  shorthand: ResourceRequirements,
  explicit: ResourceRequirements | undefined,
): ResourceRequirements => {
  if (explicit === undefined) return shorthand;
  return {
    ...shorthand,
    ...explicit,
    limits:
      shorthand.limits !== undefined || explicit.limits !== undefined
        ? { ...shorthand.limits, ...explicit.limits }
        : undefined,
  };
};

const mergeContainers = (
  containers: RevisionTemplate["containers"],
  resources: ResourceRequirements | undefined,
): RevisionTemplate["containers"] => {
  if (resources === undefined) return containers;
  if (containers === undefined || containers.length === 0) {
    return [{ resources }];
  }
  const [first, ...rest] = containers;
  if (first === undefined || isResource(first)) {
    return [{ resources }, ...containers];
  }
  const main: ContainerSpec = {
    ...first,
    resources: mergeResources(resources, first.resources),
  };
  return [main, ...rest];
};

const mergeTemplate = (props: WebsiteServiceProps): RevisionTemplate => {
  const base = props.template;
  const scaling =
    props.scaling === undefined
      ? base?.scaling
      : base?.scaling === undefined
        ? props.scaling
        : { ...props.scaling, ...base.scaling };
  return {
    ...base,
    timeout: base?.timeout ?? props.timeout,
    maxInstanceRequestConcurrency:
      base?.maxInstanceRequestConcurrency ?? props.maxInstanceRequestConcurrency,
    scaling,
    serviceAccount: base?.serviceAccount ?? props.serviceAccount,
    containers: mergeContainers(base?.containers, props.resources),
  };
};

/**
 * Cloud Run service props for a website whose image is the unbundled Node
 * program `main` plus `extraFiles`.
 */
export const websiteServiceProps = (
  props: WebsiteServiceProps & {
    env?: Record<string, WebsiteEnvValue>;
  },
  program: {
    main: string;
    extraFiles: ReadonlyArray<ExtraFile>;
    install?: string[] | undefined;
  },
): ServiceProps => {
  const forwarded = {
    serviceId: props.serviceId,
    location: props.location,
    labels: mergeLabels(props.tags, props.labels),
    annotations: props.annotations,
    description: props.description,
    ingress: props.ingress,
    invokerIamDisabled: props.invokerIamDisabled ?? props.public ?? true,
    defaultUriDisabled: props.defaultUriDisabled,
    iapEnabled: props.iapEnabled,
    customAudiences: props.customAudiences,
    traffic: props.traffic,
    template: mergeTemplate(props),
    startupProbe: props.startupProbe,
    livenessProbe: props.livenessProbe,
  } satisfies Complete<ForwardedServiceProps>;

  return {
    ...forwarded,
    main: program.main,
    // The Node serve entry is a complete program, not an Effect-native one.
    isExternal: true,
    extraFiles: program.extraFiles,
    port: WEBSITE_PORT,
    // A `Redacted` value stays `Redacted`, so the service keeps it in Secret
    // Manager instead of its revision's plain env.
    env: props.env,
    build:
      program.install !== undefined && program.install.length > 0
        ? { install: program.install }
        : undefined,
  };
};

const runFrameworkSite = Effect.fn("GCP.Website.FrameworkSite")(function* (
  id: string,
  props: FrameworkSiteProps,
  config: FrameworkSiteConfig,
) {
  const ctx = yield* AlchemyContext;
  const remoted = yield* ProviderModePolicy;
  const isLocal = ctx.dev && remoted !== true;
  const path = yield* Path.Path;
  const fs = yield* FileSystem.FileSystem;

  const build = yield* FrameworkServer("Build", {
    framework: config.framework,
    target: config.target,
    runtime: config.runtime,
    root: props.rootDir,
    env: websiteEnv(props.env),
    options: config.options,
    memo: props.memo,
    dev: withSiteRoute(id, props.dev),
  });

  if (isLocal) {
    return { url: build.url, service: undefined } satisfies FrameworkSite;
  }

  // The build runs at apply time (`Website.Server` is a resource), so its
  // attributes are Outputs here — derive every deploy input lazily.
  const buildOut = Output.mapEffect(
    ([serverEntry, distDir]: [string | undefined, string | undefined]) =>
      Effect.gen(function* () {
        if (serverEntry === undefined || distDir === undefined) {
          return yield* Effect.die(
            new FrameworkSiteError({
              framework: config.framework,
              message: `The ${config.name} build produced no Node serve entry (serverModules[0]). The Node deploy target should write serve-node.mjs.`,
            }),
          );
        }
        const main = path.resolve(initialCwd, serverEntry);
        if (!(yield* fs.exists(main).pipe(Effect.orElseSucceed(() => false)))) {
          return yield* Effect.die(
            new FrameworkSiteError({
              framework: config.framework,
              message: `The ${config.name} build produced no server entry at ${main}`,
            }),
          );
        }
        return { distDir: path.resolve(initialCwd, distDir), main };
      }),
  )(
    Output.all(
      build.serverEntry as unknown as Output.Output<string | undefined>,
      build.distDir as unknown as Output.Output<string | undefined>,
    ) as unknown as Output.Output<[string | undefined, string | undefined]>,
  );
  const main = Output.map(buildOut, (out) => out.main);

  // Always an array: `extraFiles` selects the unbundled Node image mode.
  const extraFiles = Output.mapEffect((out: { distDir: string; main: string }) =>
    packSiteExtraFiles(out.distDir, config.skipClientAssets === true ? "next" : "client").pipe(
      Effect.map((files) => files ?? []),
    ),
  )(buildOut);

  const service = yield* Service(
    "Service",
    websiteServiceProps(props, {
      main: main as unknown as string,
      extraFiles: extraFiles as unknown as ExtraFile[],
      install: config.install,
    }),
  );

  return {
    url: service.uri,
    service,
  } satisfies FrameworkSite;
});

/**
 * Shared implementation behind the GCP framework website composites:
 * `Website.Server` runs the framework toolchain (dev server / production
 * build), then a live deploy bakes `serve-node.mjs` plus the build output
 * into a Node image in Artifact Registry and runs it on a Cloud Run
 * service.
 *
 * Callers pipe `Namespace.push(id)` themselves (the composites do).
 *
 * Composite-level tagged errors (`FrameworkSiteError`, filesystem) are
 * defects — `Alchemy.Stack` only admits `ConfigError` on the user effect.
 */
export const makeFrameworkSite = (
  id: string,
  props: FrameworkSiteProps,
  config: FrameworkSiteConfig,
) => runFrameworkSite(id, props, config).pipe(Effect.orDie);

/** Push {@link id} then run {@link makeFrameworkSite}. */
export const frameworkSite = (id: string, props: FrameworkSiteProps, config: FrameworkSiteConfig) =>
  makeFrameworkSite(id, props, config).pipe(Namespace.push(id));
