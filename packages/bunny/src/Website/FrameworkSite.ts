import { AlchemyContext } from "alchemy/AlchemyContext";
import type { MemoOptions } from "alchemy/Command/Memo";
import * as DNS from "alchemy/DNS/Adapter";
import type { Input } from "alchemy/Input";
import * as Namespace from "alchemy/Namespace";
import * as Output from "alchemy/Output";
import { ProviderModePolicy } from "alchemy/ProviderMode";
import { initialCwd } from "alchemy/Util/Node";
import {
  staticConfigFromAssets,
  type WebsiteAssetsProps,
  type WebsiteNotFoundHandling,
} from "alchemy/Website/assets";
import { Server as FrameworkServer, type ServerDevProps } from "alchemy/Website/Server";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import type * as Redacted from "effect/Redacted";
import { EdgeRule } from "../CDN/EdgeRule.ts";
import { Hostname } from "../CDN/Hostname.ts";
import { PullZone } from "../CDN/PullZone.ts";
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
       * certificate are requested in the same deploy, and a deploy that
       * outran the record succeeds when run again.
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
  /** Middleware Edge Script that renders a server build's pages. `undefined` for an assets-only site. */
  readonly server: EdgeScript | undefined;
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

type SiteProps = Pick<FrameworkSiteProps, "env" | "domain" | "storage">;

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
 */
export const deploySite = Effect.fn(function* (props: {
  readonly site: SiteProps;
  /** Directory of static files to publish. */
  readonly clientDir: Input<string>;
  /** Middleware entry of a server build. */
  readonly serverEntry: Input<string> | undefined;
  readonly spa: boolean;
  readonly errorPage: string | undefined;
  readonly immutableDirectory: string | undefined;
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

  const server =
    props.serverEntry !== undefined
      ? yield* EdgeScript("Server", {
          scriptType: "middleware",
          main: props.serverEntry,
          env: site.env ?? {},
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

  const assets = yield* AssetDeployment("Assets", {
    storageZone,
    sourcePath: props.clientDir,
    exclude: NOT_ASSETS,
    pullZone,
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
  props: FrameworkSiteProps,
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

/** Push {@link id} then run {@link makeFrameworkSite}. */
export const frameworkSite = (id: string, props: FrameworkSiteProps, config: FrameworkSiteConfig) =>
  makeFrameworkSite(id, props, config).pipe(Namespace.push(id));
