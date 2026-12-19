import { AlchemyContext } from "alchemy/AlchemyContext";
import * as Command from "alchemy/Command";
import type { MemoOptions } from "alchemy/Command/Memo";
import * as Namespace from "alchemy/Namespace";
import * as Output from "alchemy/Output";
import { ProviderModePolicy } from "alchemy/ProviderMode";
import { initialCwd } from "alchemy/Util/Node";
import { loadFrontendCore } from "alchemy/Website/FrontendCore";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import type * as Redacted from "effect/Redacted";
import { deploySite, localWebsite, type FrameworkSiteProps } from "./FrameworkSite.ts";

export interface StaticSiteProps extends Pick<FrameworkSiteProps, "env" | "domain" | "storage"> {
  /**
   * Shell command that produces the site (e.g. `hugo --minify`).
   */
  command: string;
  /**
   * Directory the command writes, relative to {@link cwd}.
   */
  outdir: string;
  /**
   * Working directory for {@link command}.
   * @default process.cwd()
   */
  cwd?: string;
  /**
   * Controls which files are hashed to decide whether the build re-runs.
   * @default true
   */
  memo?: MemoOptions | boolean;
  /**
   * Answer a path that matches no file with the index page and status 200,
   * so client-side routes deep-link. A missing path with a file extension
   * (`/logo.png`) still answers 404. Mutually exclusive with
   * {@link errorPage}.
   */
  spa?: boolean;
  /**
   * Serve this page, relative to {@link outdir}, with a real `404` status
   * for requests that match no file. Mutually exclusive with {@link spa}.
   */
  errorPage?: string;
  /**
   * Directory of {@link outdir} whose file names carry a content hash
   * (e.g. `assets`). Browsers keep its files for a year; they revalidate
   * every other file on each visit.
   */
  immutableDirectory?: string;
  /**
   * Local dev configuration. When `alchemy dev` runs, the build command
   * is skipped and `command` is spawned as a long-lived child. Without
   * `dev`, the site is still built and a local static server (from
   * `@alchemy.run/frontend-frameworks`, which must be installed) serves
   * {@link outdir}. Neither path creates bunny.net resources.
   */
  dev?: {
    /**
     * Shell command to run as the local dev server (e.g. `npm run dev`).
     */
    command: string;
    /**
     * Working directory for {@link command}. Defaults to
     * {@link StaticSiteProps.cwd}.
     */
    cwd?: string;
    /**
     * Environment variables for {@link command}, merged on top of
     * `process.env`.
     */
    env?: Record<string, string | Redacted.Redacted<string>>;
    /**
     * Override for the `url` output if alchemy fails to detect it from
     * stdout of the dev command.
     */
    url?: string;
  };
}

/** `alchemy dev` could not write the entry of the local static server. */
export class StaticSiteServeEntryError extends Data.TaggedError("StaticSiteServeEntryError")<{
  readonly message: string;
  readonly cause: unknown;
}> {}

/**
 * A static site built by a shell command, stored in a bunny.net storage
 * zone and served by a pull zone.
 *
 * Hosting model: the files are in Edge Storage and the pull zone (bunny
 * CDN) is the only thing in front of them. No Edge Script, no container
 * and no server run. `StaticSite` runs the build command and syncs the
 * output directory into the zone: a file whose SHA-256 bunny.net already
 * holds is skipped, a file that is gone is deleted, and what changed is
 * purged from the pull zone. The edge keeps every file until a deploy
 * purges it, browsers revalidate on each visit, and the files of
 * `immutableDirectory` stay in browsers for a year.
 *
 * A storage zone serves `about/index.html` at `/about` and `/about/`. It
 * does not serve `about.html` at `/about`: build directory-style pages.
 * Use this when your site has its own build step (Hugo, Zola, Eleventy, or
 * any custom pipeline). For Vite-based projects, prefer
 * {@link Vite | Bunny.Website.Vite}.
 *
 * Every resource is namespaced under `id`.
 *
 * ### Basic usage
 * **Example:** Deploying a Hugo site
 * ```typescript
 * const site = yield* Bunny.Website.StaticSite("Blog", {
 *   command: "hugo --minify",
 *   outdir: "public",
 * });
 * // site.url → "https://<name>.b-cdn.net"
 * ```
 *
 * **Example:** SPA-style routing
 * ```typescript
 * const site = yield* Bunny.Website.StaticSite("App", {
 *   command: "npm run build",
 *   outdir: "dist",
 *   spa: true,
 *   immutableDirectory: "assets",
 * });
 * ```
 *
 * **Example:** Multi-page site with a real 404 page
 * ```typescript
 * const docs = yield* Bunny.Website.StaticSite("Docs", {
 *   command: "npm run build",
 *   outdir: "dist",
 *   errorPage: "404.html",
 * });
 * ```
 *
 * ### Building from a subdirectory
 * **Example:** Building a frontend in a monorepo
 * ```typescript
 * const site = yield* Bunny.Website.StaticSite("Web", {
 *   cwd: "apps/web",
 *   command: "npm run build",
 *   outdir: "dist",
 * });
 * ```
 *
 * ### Custom domains
 * **Example:** A hostname in a bunny.net DNS zone, with a free certificate
 * ```typescript
 * const site = yield* Bunny.Website.StaticSite("Blog", {
 *   command: "hugo --minify",
 *   outdir: "public",
 *   domain: { name: "blog.example.com", dns: Bunny.DNS.Adapter() },
 * });
 * // site.url → "https://blog.example.com"
 * ```
 *
 * **Example:** A hostname whose DNS you manage
 * ```typescript
 * const site = yield* Bunny.Website.StaticSite("Blog", {
 *   command: "hugo --minify",
 *   outdir: "public",
 *   domain: "blog.example.com",
 * });
 * // publish a CNAME from blog.example.com to site.pullZone.hostname
 * ```
 *
 * ### Storage
 * **Example:** Files stored in New York and replicated to Singapore
 * ```typescript
 * const site = yield* Bunny.Website.StaticSite("Blog", {
 *   command: "hugo --minify",
 *   outdir: "public",
 *   storage: { region: "NY", replicationRegions: ["SG"] },
 * });
 * ```
 *
 * ### Local development
 * **Example:** External dev server
 * ```typescript
 * const site = yield* Bunny.Website.StaticSite("App", {
 *   command: "npm run build",
 *   outdir: "dist",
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

    if (props.spa && props.errorPage) {
      return yield* Effect.die(
        `Cannot provide both "spa" and "errorPage". A SPA answers misses with the index page; "errorPage" answers them with a real 404.`,
      );
    }

    if (isLocal && props.dev) {
      const dev = yield* Command.Dev("Dev", {
        command: props.dev.command,
        cwd: props.dev.cwd ?? props.cwd,
        env: props.dev.env ?? props.env,
      });
      return dev.url.pipe(
        Output.map((detected: string | undefined) => detected ?? props.dev?.url),
        localWebsite,
      );
    }

    const build = yield* Command.Build("Build", {
      command: props.command,
      cwd: props.cwd,
      memo: props.memo,
      outdir: props.outdir,
      env: props.env,
    });

    const path = yield* Path.Path;
    const cwd = path.resolve(initialCwd, props.cwd ?? ".");
    const outdir = path.resolve(cwd, props.outdir);

    if (isLocal) {
      // Serve the built directory with the shared Node static server.
      const { NODE_SERVE_ENTRY_FILE_NAME, relativeClientDirExpression, writeNodeServeEntry } =
        yield* loadFrontendCore;
      const servePath = path.join(path.dirname(outdir), NODE_SERVE_ENTRY_FILE_NAME);
      yield* writeNodeServeEntry({
        output: {
          clientDirectory: outdir,
          serverModules: [],
          externalWorkspaces: new Set<string>(),
        },
        servePath,
        serveModuleName: NODE_SERVE_ENTRY_FILE_NAME,
        clientDirExpression: relativeClientDirExpression(servePath, outdir),
        notFoundHandling:
          props.errorPage !== undefined ? "404-page" : props.spa === true ? "spa" : "none",
        printUrl: true,
        platform: "node",
      }).pipe(
        // A stack's program has no error channel for this: die with a named
        // error, as the sibling providers' composites do.
        Effect.catch((cause) =>
          Effect.die(
            new StaticSiteServeEntryError({
              message: `Failed to write the static server entry at ${servePath}`,
              cause,
            }),
          ),
        ),
      );
      const runtime = yield* Effect.sync(() => process.execPath);
      const dev = yield* Command.Dev("Dev", {
        command: `${runtime} ${servePath}`,
        cwd: path.dirname(servePath),
        env: {
          ...props.env,
          // Restarts the server when the build output changes.
          ALCHEMY_BUILD_HASH: Output.map(build.hash.output, (hash) => hash ?? ""),
          PORT: "0",
          HOST: "127.0.0.1",
        },
      });
      return localWebsite(dev.url);
    }

    // The build output is the site: publish it as-is. `build.outdir` orders
    // the upload after the build.
    return yield* deploySite({
      site: props,
      clientDir: Output.map(build.outdir, (dir) => path.resolve(initialCwd, dir)),
      serverEntry: undefined,
      spa: props.spa === true,
      errorPage: props.errorPage,
      immutableDirectory: props.immutableDirectory,
    });
  }).pipe(Namespace.push(id));
