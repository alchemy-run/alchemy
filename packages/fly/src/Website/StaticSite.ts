import { AlchemyContext } from "alchemy/AlchemyContext";
import * as Command from "alchemy/Command";
import type { MemoOptions } from "alchemy/Command/Memo";
import * as Namespace from "alchemy/Namespace";
import * as Output from "alchemy/Output";
import { ProviderModePolicy } from "alchemy/ProviderMode";
import { initialCwd } from "alchemy/Util/Node";
import { sha256 } from "alchemy/Util/sha256";
import { loadFrontendCore } from "alchemy/Website/FrontendCore";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import type * as Redacted from "effect/Redacted";
import { App } from "../App.ts";
import { Certificate } from "../Certificate.ts";
import { IpAssignment } from "../IpAssignment.ts";
import { Service, type ServiceProps } from "../Service.ts";
import {
  type FrameworkSite,
  FrameworkSiteError,
  publishWebsiteDomainDns,
  type Ref,
  type WebsiteAssetsProps,
  type WebsiteDomain,
  staticConfigFromAssets,
  websiteDomainName,
} from "./FrameworkSite.ts";

const DEFAULT_PORT = 3000;
const STATIC_ASSETS_DEST = "dist";

const sanitizeSiteId = (id: string) => {
  const sanitized = id
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return sanitized.length > 0 ? sanitized : "site";
};

const resolveRef = <T>(ref: Ref<T>) => (Effect.isEffect(ref) ? ref : Effect.succeed(ref));

export interface StaticSiteProps {
  /** Deployment strategy forwarded to the hosted Fly Service. */
  deploy?: ServiceProps["deploy"];
  /** Process shutdown policy for the generated server. */
  shutdown?: ServiceProps["shutdown"];
  /** Named Machine readiness checks. */
  checks?: ServiceProps["checks"];
  /** Override proxy services and their routing health checks. */
  services?: ServiceProps["services"];
  /**
   * Path to the local site directory (working directory for
   * {@link build.command}).
   * @default "."
   */
  path?: string;
  /**
   * Build executed before deploy.
   */
  build: {
    /** Shell command that produces the site (e.g. `"hugo --minify"`). */
    command: string;
    /** Directory the command writes, relative to {@link path}. */
    output: string;
    /** Environment variables for the build command. */
    env?: Record<string, string | Redacted.Redacted<string>>;
  };
  /**
   * Controls which files are hashed to decide whether the build re-runs.
   * @default true
   */
  memo?: MemoOptions | boolean;
  /**
   * Process environment for the hosted static server.
   */
  env?: Record<string, string | Redacted.Redacted<string>>;
  /**
   * Miss handling for the generated file server.
   */
  assets?: WebsiteAssetsProps;
  /**
   * Parent Fly App. When omitted, a `Fly.App` is created. The Service
   * stays in the caller namespace; only `Build` / `Dev` are pushed.
   */
  app?: Ref<App>;
  /**
   * Optional custom hostname. Requests ACME (`Fly.Certificate`) on the App
   * and `url` becomes `https://<domain>`.
   *
   * A string (or `{ name }`) leaves DNS to you. Set `dns` (e.g.
   * `{ name: "www.example.com", dns: Cloudflare.DNS.Adapter() }`) to
   * publish the ACME challenge `CNAME` and the `A` / `AAAA` records
   * through that DNS host. See
   * [DNS Adapters](/infrastructure-as-code/dns-adapters).
   */
  domain?: WebsiteDomain;
  /**
   * User-defined tags. Accepted for API parity; Fly Services do not
   * surface resource tags.
   */
  tags?: Record<string, string>;
  /**
   * Local dev configuration. When `alchemy dev` runs with `dev.command`,
   * the build is skipped and `command` is spawned as a long-lived child.
   */
  dev?: {
    /**
     * Shell command to run as the local dev server (e.g. `npm run dev`).
     */
    command: string;
    /**
     * Working directory for {@link command}. Defaults to {@link cwd}.
     */
    cwd?: string;
    /**
     * Environment variables for {@link command}.
     */
    env?: Record<string, string | Redacted.Redacted<string>>;
    /**
     * Override for the `url` output if alchemy fails to detect it from
     * stdout of the dev command.
     */
    url?: string;
  };
}

/**
 * Deploy a static site built by a shell command to Fly.
 *
 * `StaticSite` runs a build command (e.g. `npm run build` / `hugo`),
 * content-hashes the output directory, and deploys a Service that serves
 * those files (plus `/health`). Use this when the site has its own build
 * step — Hugo, Zola, Eleventy, or any custom pipeline.
 *
 * For Vite-based projects, prefer `Fly.Website.Vite`.
 *
 * `Build` / `Dev` use constant logical ids under `Namespace.push(id)`.
 * The Service stays in the caller namespace (same as
 * `Cloudflare.Website.StaticSite`).
 *
 *
 * ### Basic Usage
 * **Example:** Deploying a Hugo site
 * ```typescript
 * const site = yield* Fly.Website.StaticSite("Blog", {
 *   build: { command: "hugo --minify", output: "public" },
 * });
 * ```
 *
 * **Example:** SPA-style routing
 * ```typescript
 * const site = yield* Fly.Website.StaticSite("App", {
 *   build: { command: "npm run build", output: "dist" },
 *   assets: { notFoundHandling: "single-page-application" },
 * });
 * ```
 *
 * ### Building from a Subdirectory
 * **Example:** Building a frontend in a monorepo
 * ```typescript
 * const site = yield* Fly.Website.StaticSite("Web", {
 *   path: "apps/web",
 *   build: { command: "npm run build", output: "dist" },
 * });
 * ```
 *
 * ### Local Development
 * **Example:** External dev command
 * ```typescript
 * const site = yield* Fly.Website.StaticSite("App", {
 *   build: { command: "npm run build", output: "dist" },
 *   dev: { command: "npm run dev" },
 * });
 * ```
 *
 * @resource
 * @product Website
 */
export const StaticSite = (id: string, props: StaticSiteProps) =>
  Effect.gen(function* () {
    const ctx = yield* AlchemyContext;
    const remoted = yield* ProviderModePolicy;
    const isLocal = ctx.dev && remoted !== true;
    const path = yield* Path.Path;

    const empty = (): FrameworkSite => ({
      url: undefined,
      app: undefined,
      service: undefined,
      ip: undefined,
      ipv6: undefined,
      certificate: undefined,
    });

    if (isLocal && props.dev) {
      const dev = yield* Command.Dev("Dev", {
        command: props.dev.command,
        cwd: props.dev.cwd ?? props.path,
        env: props.dev.env ?? props.env,
      }).pipe(Namespace.push(id));
      const url = Output.map(dev.url, (value) => value ?? props.dev?.url);
      return { ...empty(), url };
    }

    const build = yield* Command.Build("Build", {
      command: props.build.command,
      cwd: props.path,
      memo: props.memo,
      outdir: props.build.output,
      env: props.build.env ?? props.env,
    }).pipe(Namespace.push(id));

    const internal = staticConfigFromAssets(props.assets);
    const notFoundHandling =
      internal.errorPage !== undefined
        ? ("404-page" as const)
        : internal.spa === true
          ? ("spa" as const)
          : ("none" as const);
    const htmlHandling = props.assets?.htmlHandling;

    const servePath = Output.mapEffect((builtOutdir: string) =>
      Effect.gen(function* () {
        const resolvedOutdir = path.resolve(initialCwd, builtOutdir);
        const { NODE_SERVE_ENTRY_FILE_NAME, relativeClientDirExpression, writeNodeServeEntry } =
          yield* loadFrontendCore;
        const hash = (yield* sha256(
          `${id}\0${resolvedOutdir}\0${isLocal ? "local" : "live"}`,
        )).slice(0, 12);
        const serveDir = path.join(
          ctx.dotAlchemy,
          "fly-static-site",
          `${sanitizeSiteId(id)}-${hash}`,
        );
        const entryPath = path.join(serveDir, NODE_SERVE_ENTRY_FILE_NAME);
        yield* writeNodeServeEntry({
          output: {
            clientDirectory: resolvedOutdir,
            serverModules: [],
            externalWorkspaces: new Set<string>(),
          },
          servePath: entryPath,
          serveModuleName: NODE_SERVE_ENTRY_FILE_NAME,
          clientDirExpression: isLocal
            ? relativeClientDirExpression(entryPath, resolvedOutdir)
            : `fileURLToPath(new URL(${JSON.stringify(`./${STATIC_ASSETS_DEST}/`)}, import.meta.url))`,
          notFoundHandling,
          htmlHandling,
          printUrl: isLocal,
          platform: "node",
        });
        return entryPath;
      }).pipe(
        Effect.catch((cause) =>
          Effect.die(
            new FrameworkSiteError({
              framework: "static",
              message: "Failed to write the StaticSite Node serve entry",
              cause,
            }),
          ),
        ),
      ),
    )(build.outdir as unknown as Output.Output<string>);

    if (isLocal) {
      const runtime = yield* Effect.sync(() => process.execPath);
      const dev = yield* Command.Dev("Dev", {
        command: Output.map(
          servePath,
          (entryPath) => `${runtime} ${entryPath}`,
        ) as unknown as string,
        cwd: Output.map(build.outdir, (dir) => path.resolve(initialCwd, dir)) as unknown as string,
        env: {
          ...props.env,
          PORT: "0",
          HOST: "127.0.0.1",
          ALCHEMY_BUILD_HASH: build.hash.output as unknown as string,
          ALCHEMY_SERVE_CONFIG: `${notFoundHandling}:${htmlHandling ?? "none"}`,
        },
      }).pipe(Namespace.push(id));
      return { ...empty(), url: Output.map(dev.url, (value) => value) };
    }

    const ownsApp = props.app === undefined;
    const app = ownsApp
      ? yield* App("App").pipe(Namespace.push(id))
      : yield* resolveRef(props.app!);

    const ip = ownsApp
      ? yield* IpAssignment("Shared", { app, type: "shared_v4" }).pipe(Namespace.push(id))
      : undefined;
    const ipv6 = ownsApp
      ? yield* IpAssignment("V6", { app, type: "v6" }).pipe(Namespace.push(id))
      : undefined;

    // Serve the built tree from the Machine. Fly Tigris `statics` on
    // `urlPrefix: "/"` do not rewrite HTML routes and hang GET `/`.
    // Hashed `/assets` still go to Tigris on FrameworkSite.
    const service = yield* Service(id, {
      app,
      deploy: props.deploy,
      shutdown: props.shutdown,
      checks: props.checks,
      services: props.services,
      main: servePath as unknown as string,
      port: DEFAULT_PORT,
      // Generated static-file server is a complete bun/node program.
      isExternal: true,
      env: props.env,
      extraFiles: [
        {
          // Keep the build dependency so planning cannot hash the previous artifact.
          source: Output.map(build.outdir, (dir) => path.resolve(initialCwd, dir)),
          dest: STATIC_ASSETS_DEST,
        },
      ],
    });

    const domainName = websiteDomainName(props.domain);
    const certApp =
      ip !== undefined && ipv6 !== undefined
        ? (Output.map(
            Output.all(
              Output.of(app) as unknown as Output.Output<App["Attributes"]>,
              ip.ip as unknown as Output.Output<string>,
              ipv6.ip as unknown as Output.Output<string>,
            ) as unknown as Output.Output<[App["Attributes"], string, string]>,
            ([resolvedApp]) => resolvedApp,
          ) as unknown as App)
        : app;
    const certificate =
      domainName !== undefined
        ? yield* Certificate("Certificate", {
            app: certApp,
            hostname: domainName,
            kind: "acme",
          }).pipe(Namespace.push(id))
        : undefined;
    if (props.domain !== undefined && certificate !== undefined) {
      yield* publishWebsiteDomainDns({
        domain: props.domain,
        certificate,
        ip,
        ipv6,
      }).pipe(Namespace.push(id));
    }

    const url = domainName !== undefined ? `https://${domainName}` : app.url;

    return { url, app, service, ip, ipv6, certificate };
  }).pipe(Effect.orDie);
