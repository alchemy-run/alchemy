import { AlchemyContext } from "alchemy/AlchemyContext";
import type { MemoOptions } from "alchemy/Command/Memo";
import * as DNS from "alchemy/DNS/Adapter";
import type { Input } from "alchemy/Input";
import * as Output from "alchemy/Output";
import { ProviderModePolicy } from "alchemy/ProviderMode";
import type { ExtraFile } from "alchemy/Util/extraFiles";
import { initialCwd } from "alchemy/Util/Node";
import {
  staticConfigFromAssets,
  type WebsiteAssetsProps,
  type WebsiteNotFoundHandling,
} from "alchemy/Website/assets";
import { packSiteExtraFiles } from "alchemy/Website/packExtraFiles";
import { Server as FrameworkServer, type ServerDevProps } from "alchemy/Website/Server";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import type * as Redacted from "effect/Redacted";
import { EdgeRule } from "../CDN/EdgeRule.ts";
import { Hostname } from "../CDN/Hostname.ts";
import { PullZone } from "../CDN/PullZone.ts";
import { Application, type ApplicationPropsBase } from "../Containers/Application.ts";
import type { Providers } from "../Providers.ts";
import { EdgeScript } from "../Scripting/EdgeScript.ts";
import { StorageZone, type StorageZoneProps } from "../Storage/StorageZone.ts";
import { AssetDeployment } from "./AssetDeployment.ts";

export type { ServerDevProps, WebsiteAssetsProps, WebsiteNotFoundHandling };
export { staticConfigFromAssets };

/**
 * Custom hostname of a bunny.net website: the hostname itself, or
 * `{ name, dns }` to publish its record through a DNS adapter.
 */
export type WebsiteDomain =
  | string
  | {
      /** Hostname, e.g. `www.example.com`. */
      name: string;
      /**
       * DNS host that publishes the `CNAME` to the site's pull zone (see
       * [DNS Adapters](/infrastructure-as-code/dns-adapters)), e.g.
       * `Bunny.DNS.Adapter()` or `Cloudflare.DNS.Adapter()`. A Cloudflare
       * record must be DNS-only. Omitted: publish the `CNAME` to the site's
       * `pullZone.hostname` yourself.
       */
      dns?: DNS.DnsConfig;
      /**
       * Have bunny.net issue and renew a free certificate for the hostname
       * and redirect HTTP to HTTPS. bunny.net validates over DNS, so the
       * `CNAME` must resolve first: with a `dns` adapter the record and the
       * certificate are requested in the same deploy, and the request is
       * retried for about 70 seconds until the record resolves.
       * @default true with `dns`, false without
       */
      certificate?: boolean;
    };

/** The hostname of a {@link WebsiteDomain}. */
export const websiteDomainName = (domain: WebsiteDomain | undefined): string | undefined =>
  domain === undefined || typeof domain === "string" ? domain : domain.name;

/**
 * Props shared by every bunny.net framework website composite.
 */
export interface FrameworkSiteProps {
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
   * Options for the local dev server that runs this site under
   * `alchemy dev`.
   */
  dev?: ServerDevProps;
  /**
   * Environment for the build, the local framework dev server and (for
   * server builds) the Edge Script that renders pages: a plain value
   * becomes a script variable, a `Redacted` one a script secret. Accepts
   * `Output`s (e.g. `API_URL: api.url`).
   */
  env?: Record<string, string | Redacted.Redacted<string> | Output.Output<string | undefined>>;
  /**
   * Static-asset routing (`notFoundHandling`, `htmlHandling`). A storage
   * zone serves `about/index.html` at `/about` and `/about/` but never
   * `about.html` at `/about`, so `htmlHandling: "drop-trailing-slash"` has
   * no effect on an assets-only site.
   */
  assets?: WebsiteAssetsProps;
  /**
   * Custom hostname added to the site's pull zone with `Bunny.CDN.Hostname`.
   *
   * A string leaves DNS to you: publish a `CNAME` to the site's
   * `pullZone.hostname`. `{ name, dns }` (e.g.
   * `{ name: "www.example.com", dns: Bunny.DNS.Adapter() }`) publishes it
   * through the DNS host and requests a free certificate.
   */
  domain?: WebsiteDomain;
  /**
   * Where the storage zone that holds the static files keeps them. The
   * pull zone caches them at every edge, so this decides only how far a
   * cache miss travels.
   * @default { region: "DE" }
   */
  storage?: Pick<StorageZoneProps, "region" | "replicationRegions" | "tier">;
}

/**
 * Props of a website whose server runs in a Magic Containers application
 * (see {@link FrameworkSiteConfig.container}).
 */
export interface ContainerSiteProps {
  /**
   * Where the server's image is pushed and bunny.net pulls it from. Alchemy
   * builds the image, and bunny.net's own registry does not accept an
   * account API key, so a deploy needs a repository of yours:
   * `{ repository: "ghcr.io/acme/web" }`. Not needed under `alchemy dev`.
   */
  push?: ApplicationPropsBase["push"];
  /**
   * Registry bunny.net pulls the image through: a
   * `Bunny.Containers.Registry`, or its `registryId`. Needed when `push`
   * names a private repository, or a host other than Docker Hub and GitHub
   * Container Registry.
   * @default public Docker Hub and GitHub Container Registry
   */
  registry?: ApplicationPropsBase["registry"];
  /**
   * Where the container runs and how many instances it has.
   * @default one instance in `DE`
   */
  container?: Pick<
    ApplicationPropsBase,
    "regions" | "additionalRegions" | "maxRegions" | "autoscaling"
  >;
}

/** Per-framework wiring for {@link makeFrameworkSite}. */
export interface FrameworkSiteConfig {
  /** Display name used in error messages (e.g. `"SvelteKit"`). */
  name: string;
  /** Framework-integration module specifier. */
  framework: string;
  /**
   * Deploy-target module specifier. For a server build it is the
   * framework's bunny.net target
   * (`@alchemy.run/frontend-frameworks/<fw>/bunny`): its server entry
   * default-exports the middleware hooks of a pull zone. An assets-only
   * framework uses its Node target and only the client directory is
   * uploaded.
   */
  target: string;
  /**
   * The framework's default JS runtime for its dev server; `dev.runtime`
   * overrides it.
   * @default the engine's runtime
   */
  runtime?: "node" | "bun";
  /**
   * Framework-specific build options forwarded to the integration (e.g.
   * `{ kit }`, `{ nuxt }`, `{ astro }`). Must be JSON-serializable.
   */
  options?: Record<string, unknown> | undefined;
  /**
   * Assets-only mode: no server modules (or every page prerendered). The
   * build's client directory is the whole site and no Edge Script is
   * created.
   */
  static?: { spa?: boolean | undefined; errorPage?: string | undefined } | undefined;
  /**
   * Directory of the client output whose file names carry a content hash
   * (`assets` for Vite, `_astro` for Astro). Browsers cache its files for a
   * year; they revalidate every other file. A server build's middleware
   * reads it from the build instead.
   */
  immutableDirectory?: string | undefined;
  /**
   * Run the server in a Magic Containers application instead of an Edge
   * Script, for a framework whose server cannot be one module on Deno. The
   * target is then the framework's Node server plus two things of its
   * own: the directory of static files as the build's client directory,
   * and the pull zone's middleware module.
   */
  container?:
    | {
        /** The pull zone's middleware module the target writes, relative to the build's dist directory. */
        middleware: string;
        /**
         * What the image holds next to the serve entry: the dist directory
         * (`"client"`), or a Next.js app's `.next`, `public/` and config
         * (`"next"`).
         */
        files: "client" | "next";
        /** Packages `npm install`ed into the image instead of bundled, at the versions the project resolves. */
        install?: string[] | undefined;
      }
    | undefined;
}

/** Outputs of a bunny.net framework or static website. */
export interface Website {
  /**
   * Local framework URL under `alchemy dev`; on deploy, the custom domain
   * when it has a certificate, else the pull zone (`https://<name>.b-cdn.net`).
   */
  readonly url: string | Output.Output<string | undefined> | undefined;
  /** Storage zone holding the static files. `undefined` during `alchemy dev`. */
  readonly storageZone: StorageZone | undefined;
  /** Pull zone that serves the site. `undefined` during `alchemy dev`. */
  readonly pullZone: PullZone | undefined;
  /** The uploaded static files. `undefined` during `alchemy dev`. */
  readonly assets: AssetDeployment | undefined;
  /**
   * Middleware Edge Script on the pull zone: it renders a server build's
   * pages, or sets the cache policy of the ones {@link application}
   * renders. `undefined` for an assets-only site.
   */
  readonly server: EdgeScript | undefined;
  /** Magic Containers application that renders the pages of a container-hosted site. */
  readonly application?: Application | undefined;
  /** Custom hostname on the pull zone. `undefined` without `domain`. */
  readonly domain: Hostname | undefined;
}

/** A {@link Website} for `alchemy dev`, where only the local URL exists. */
export const localWebsite = (url: Website["url"]): Website => ({
  url,
  storageZone: undefined,
  pullZone: undefined,
  assets: undefined,
  server: undefined,
  domain: undefined,
});

/** Files a Node target leaves in the client directory that are not part of the site. */
const NOT_ASSETS = ["serve-node.mjs"];

/** A year: how long browsers keep a content-hashed file. */
const IMMUTABLE_SECONDS = "31536000";

/**
 * Where a server build's middleware answers its release, and what a release
 * looks like in the entry `@alchemy.run/frontend-frameworks`' bunny.net
 * target writes (`BUNNY_RELEASE_PATH` in its `core/BunnyServe.ts`). That
 * package can't be a dependency of this one: change both together.
 */
const RELEASE_PATH = "/.alchemy-release";
const RELEASE_PATTERN = /alchemy-release:[0-9a-f]{16}/;

type SiteProps = Pick<FrameworkSiteProps, "env" | "domain" | "storage">;

/** bunny.net's limit on one edge rule: 5 triggers of 5 patterns each (probed 2026-12-19). */
const RULE_TRIGGERS = 5;
const TRIGGER_PATTERNS = 5;

/**
 * URL paths of the files in `clientDir`, as edge rule patterns: `/name` for
 * a top-level file, `/dir/*` for a directory. A directory holding nothing
 * but one directory is narrowed to it, so a Next.js build's `_next/static`
 * claims `/_next/static/*` and leaves `/_next/image` to the server.
 * Directories come first: when a site has more than the 25 an edge rule
 * can name, the files left out are the single ones.
 */
const storedPaths = Effect.fn(function* (clientDir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directories: string[] = [];
  const files: string[] = [];
  for (const name of (yield* fs.readDirectory(clientDir)).sort()) {
    let relative = name;
    let stat = yield* fs.stat(path.join(clientDir, relative));
    while (stat.type === "Directory") {
      const children = yield* fs.readDirectory(path.join(clientDir, relative));
      if (children.length !== 1) break;
      const child = yield* fs.stat(path.join(clientDir, relative, children[0]!));
      if (child.type !== "Directory") break;
      relative = `${relative}/${children[0]!}`;
      stat = child;
    }
    if (stat.type === "Directory") directories.push(`/${relative}/*`);
    else if (stat.type === "File" && !NOT_ASSETS.includes(name)) files.push(`/${name}`);
  }
  return [...directories, ...files];
});

// An Output can't fail, and a directory that can't be read stores nothing a
// rule could name: every request is rendered. The site's `AssetDeployment`
// reads the same directory: a missing one uploads no file, and one it can't
// read fails the deploy with the file system's own error.
const readableStoredPaths = (clientDir: string) =>
  storedPaths(clientDir).pipe(Effect.orElseSucceed((): string[] => []));

/**
 * Host the site: storage zone → (Edge Script) → pull zone → upload and
 * purge → custom hostname.
 *
 * An assets-only site is a storage zone behind a pull zone and nothing
 * else: the zone answers a miss with the index page (`spa`) or the error
 * page, the pull zone makes browsers revalidate, and an edge rule lets
 * them keep content-hashed files for a year.
 *
 * A server build adds one middleware Edge Script on the same pull zone. It
 * renders every request that is not for a stored file and sets the cache
 * policy of the stored ones, so the pull zone respects what it is given:
 * query strings and cookies are part of a rendered request.
 *
 * A container-hosted site keeps the storage zone as the pull zone's
 * origin and adds one edge rule: a request for anything but a stored file
 * has its origin switched to a Magic Containers application running the
 * framework's Node server. bunny.net connects to the container itself, so
 * a static file never reaches it and a page makes no extra hop: measured
 * 2026-12-19, a rendered page took 50 to 85 ms this way, against 105 to
 * 480 ms when the middleware fetched the container's own CDN endpoint
 * (45 ms when called directly). The middleware only sets cache policy, and
 * the site's `env` goes to the container.
 *
 * The rule names the stored paths, and an edge rule holds 25 patterns: a
 * site with more top-level files than that (or with a custom domain, which
 * doubles them) has the rest served by the container, which holds the same
 * files.
 */
export const deploySite = Effect.fn(function* (props: {
  readonly site: SiteProps;
  /** Directory of static files to publish. */
  readonly clientDir: Input<string>;
  /** Middleware entry of a server build. */
  readonly serverEntry: Output.Output<string> | undefined;
  readonly spa: boolean;
  readonly errorPage: string | undefined;
  readonly immutableDirectory: string | undefined;
  /** The server program and image of a container-hosted site. */
  readonly container?:
    | (ContainerSiteProps & {
        /** The Node serve entry the container runs. */
        readonly main: Input<string>;
        /** Files the image holds next to the serve entry. */
        readonly extraFiles: Input<ReadonlyArray<ExtraFile>>;
        /** Packages installed into the image, at the versions the project's lockfile resolves. */
        readonly packages: ReadonlyArray<string> | undefined;
        /** The directory of static files, once built: its listing names the stored paths. */
        readonly clientDir: Output.Output<string>;
      })
    | undefined;
}): Effect.fn.Return<Website, never, Providers> {
  const { site } = props;
  const storageZone = yield* StorageZone("Storage", {
    ...site.storage,
    custom404FilePath: props.spa
      ? "/index.html"
      : props.errorPage !== undefined
        ? `/${props.errorPage.replace(/^\/+/, "")}`
        : undefined,
    rewrite404To200: props.spa,
  });

  const container = props.container;
  // Typed as the application's own default environment, so the resource is
  // a plain `Application`.
  const containerEnv: Record<string, any> = site.env ?? {};
  const application: Application | undefined =
    container !== undefined
      ? yield* Application("Container", {
          ...container.container,
          main: container.main,
          extraFiles: container.extraFiles,
          packages: container.packages,
          push: container.push,
          registry: container.registry,
          env: containerEnv,
        })
      : undefined;

  const server: EdgeScript | undefined =
    props.serverEntry !== undefined
      ? yield* EdgeScript("Server", {
          scriptType: "middleware",
          main: props.serverEntry,
          env: application !== undefined ? {} : (site.env ?? {}),
        })
      : undefined;

  const pullZone = yield* PullZone(
    "Cdn",
    server !== undefined
      ? {
          storageZoneId: storageZone.storageZoneId,
          middlewareScriptId: server.scriptId,
          ignoreQueryStrings: false,
          disableCookies: false,
        }
      : {
          storageZoneId: storageZone.storageZoneId,
          // The edge keeps a file until the deploy purges it; browsers ask
          // the edge every time.
          browserCacheMaxAge: 0,
        },
  );
  if (server === undefined && props.immutableDirectory) {
    yield* EdgeRule("Immutable", {
      pullZoneId: pullZone.pullZoneId,
      description: "Browsers keep content-hashed files for a year",
      actionType: "overrideBrowserCacheTime",
      actionParameter1: IMMUTABLE_SECONDS,
      triggers: [{ type: "url", patternMatches: [`*/${props.immutableDirectory}/*`] }],
    });
  }

  if (application !== undefined && container !== undefined) {
    const custom = websiteDomainName(site.domain);
    yield* EdgeRule("Render", {
      pullZoneId: pullZone.pullZoneId,
      description: "Everything but the stored files is rendered by the container",
      actionType: "originMagicContainers",
      actionParameter1: application.applicationId,
      actionParameter2: Output.map(application.endpoints, (endpoints) => endpoints.web?.endpointId),
      // The rule applies when the URL is none of the stored ones.
      triggerMatchingType: "all",
      triggers: Output.mapEffect(([clientDir, hostname]: [string, string]) =>
        Effect.map(readableStoredPaths(clientDir), (paths) => {
          const hosts = custom === undefined ? [hostname] : [hostname, custom];
          const patterns = paths
            .flatMap((stored) => hosts.map((host) => `https://${host}${stored}`))
            .slice(0, RULE_TRIGGERS * TRIGGER_PATTERNS);
          // No stored file at all: a pattern no URL has, so every request is rendered.
          if (patterns.length === 0) patterns.push(`https://${hostname}/.alchemy-no-stored-files`);
          return Array.from(
            { length: Math.ceil(patterns.length / TRIGGER_PATTERNS) },
            (_, index) => ({
              type: "url" as const,
              patternMatches: patterns.slice(
                index * TRIGGER_PATTERNS,
                (index + 1) * TRIGGER_PATTERNS,
              ),
              patternMatchingType: "none" as const,
            }),
          );
        }),
      )(Output.all(container.clientDir, pullZone.hostname)),
    });
  }

  const assets = yield* AssetDeployment("Assets", {
    storageZone,
    sourcePath: props.clientDir,
    exclude: NOT_ASSETS,
    pullZone,
    // The Edge Script that renders the pages names its release; a
    // container's rollout already waits for the new image.
    serving:
      props.serverEntry === undefined || application !== undefined
        ? undefined
        : Output.mapEffect((entry: string) =>
            Effect.gen(function* () {
              const fs = yield* FileSystem.FileSystem;
              const source = yield* fs.readFileString(entry);
              const release = source.match(RELEASE_PATTERN)?.[0];
              return release === undefined ? undefined : { path: RELEASE_PATH, body: release };
            }).pipe(
              // An entry without a release (another target wrote it): no wait.
              Effect.catch(() => Effect.succeed(undefined)),
            ),
          )(props.serverEntry),
    // A new release, or a new image, renders other pages than the ones the
    // edge kept. The image's hash is known only once its rollout is over.
    purgeKey:
      server === undefined
        ? undefined
        : application === undefined
          ? Output.map(server.releaseId, (release) => String(release ?? ""))
          : Output.map(
              Output.all(server.releaseId, application.codeHash),
              ([release, image]) => `${release ?? ""}:${image ?? ""}`,
            ),
  });

  const name = websiteDomainName(site.domain);
  let domain: Hostname | undefined;
  let secure = false;
  if (name !== undefined) {
    const dnsConfig = typeof site.domain === "object" ? site.domain.dns : undefined;
    if (dnsConfig !== undefined) {
      const dns = yield* DNS.resolve(dnsConfig);
      // Not "Domain": an adapter may name its record by the bare id, which
      // would collide with the Hostname below.
      yield* dns.alias("DomainAlias", { name, target: { hostname: pullZone.hostname } });
    }
    secure =
      (typeof site.domain === "object" ? site.domain.certificate : undefined) ??
      dnsConfig !== undefined;
    domain = yield* Hostname("Domain", {
      pullZoneId: pullZone.pullZoneId,
      hostname: name,
      certificate: secure ? "free" : undefined,
      forceSsl: secure,
    });
  }

  return {
    url: name !== undefined && secure ? `https://${name}` : pullZone.url,
    storageZone,
    pullZone,
    assets,
    server,
    application,
    domain,
  } satisfies Website;
});

/**
 * Shared implementation behind the bunny.net framework website composites,
 * and the only place that decides where a site runs.
 *
 * The site is built through the framework's deploy target. Its client
 * directory goes to a storage zone served by a pull zone, so every site is
 * on the CDN and an assets-only build runs no compute. A server build's
 * handler runs as a middleware Edge Script on that pull zone: bunny.net's
 * function runtime, billed per request, with no container and no instance
 * to keep warm. The script is one bundled file of at most 10 MB that must
 * start within 500 ms.
 *
 * During `alchemy dev` the site is the framework's own dev server and no
 * bunny.net resources are declared; `Alchemy.remote()` opts back into the
 * live deployment.
 */
export const makeFrameworkSite = Effect.fn("Bunny.Website.FrameworkSite")(function* (
  _id: string,
  props: FrameworkSiteProps & ContainerSiteProps,
  config: FrameworkSiteConfig,
) {
  const ctx = yield* AlchemyContext;
  const remoted = yield* ProviderModePolicy;
  const path = yield* Path.Path;

  if (config.static?.spa && config.static.errorPage) {
    return yield* Effect.die(
      `Cannot provide both "spa" and "errorPage". A SPA answers misses with the index page; "errorPage" answers them with a real 404.`,
    );
  }

  const build = yield* FrameworkServer("Build", {
    framework: config.framework,
    target: config.target,
    runtime: config.runtime,
    root: props.rootDir,
    env: props.env,
    options: config.options,
    memo: props.memo,
    dev: props.dev,
  });

  if (ctx.dev && remoted !== true) return localWebsite(build.url);

  // The build runs at apply time; its attributes are Outputs here.
  const built = (what: string) =>
    Output.mapEffect((value: string | undefined) =>
      value === undefined
        ? Effect.die(new Error(`The ${config.name} build produced no ${what}.`))
        : Effect.succeed(path.resolve(initialCwd, value)),
    );
  const clientDir = built("client directory to publish")(build.clientDir);

  if (config.static !== undefined) {
    return yield* deploySite({
      site: props,
      clientDir,
      serverEntry: undefined,
      spa: config.static.spa === true,
      errorPage: config.static.errorPage,
      immutableDirectory: config.immutableDirectory,
    });
  }
  if (config.container !== undefined) {
    const { middleware, files, install } = config.container;
    const distDir = built("output directory")(build.distDir);
    return yield* deploySite({
      site: props,
      clientDir,
      serverEntry: Output.map(distDir, (dir) => path.join(dir, middleware)),
      spa: false,
      errorPage: undefined,
      immutableDirectory: undefined,
      container: {
        push: props.push,
        registry: props.registry,
        container: props.container,
        main: built("Node serve entry")(build.serverEntry),
        clientDir,
        extraFiles: Output.mapEffect((dir: string) =>
          Effect.map(packSiteExtraFiles(dir, files), (found) => found ?? []),
        )(distDir),
        // Installed at the versions the project's lockfile resolves.
        packages: install,
      },
    });
  }
  return yield* deploySite({
    site: props,
    clientDir,
    serverEntry: built("server entry (its bunny.net target writes the middleware module)")(
      build.serverEntry,
    ),
    spa: false,
    errorPage: undefined,
    immutableDirectory: undefined,
  });
});
