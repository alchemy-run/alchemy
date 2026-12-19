import * as Namespace from "alchemy/Namespace";
import {
  makeFrameworkSite,
  type ContainerSiteProps,
  type FrameworkSiteProps,
} from "./FrameworkSite.ts";

/**
 * The framework-integration module that drives `next build` and is also
 * its bunny.net deploy target: the Node server for a container, the static
 * files for the storage zone, and the pull zone's middleware module.
 */
export const NEXTJS_BUNNY_FRAMEWORK_SPECIFIER = "@alchemy.run/frontend-frameworks/nextjs/bunny";

export interface NextjsProps extends FrameworkSiteProps, ContainerSiteProps {}

/**
 * A [Next.js](https://nextjs.org) application on bunny.net. A pull zone
 * serves the site: `/_next/static/*` and the `public/` files come from a
 * storage zone and never reach the server, and every other path (pages,
 * route handlers, `/_next/image`) is rendered by `next` in a
 * `Bunny.Containers.Application` (Magic Containers), which an edge rule
 * makes the origin of those paths. The edge keeps what Next marks
 * cacheable (a static page, an ISR page for its `revalidate` window), and
 * a deploy purges it.
 *
 * Next.js is the one framework here that runs in a container. Its server
 * loads its manifests, pages and `node_modules` from disk at run time and
 * evaluates them with `node:vm`, which bunny.net's Edge Scripting runtime
 * refuses, so it cannot be the single module an Edge Script is. The
 * container runs `next build`'s output under a long-running
 * `next({ dev: false })` (not OpenNext); `next`, `react` and `react-dom`
 * are installed in the image at the versions your project resolves.
 *
 * Alchemy builds that image with the local Docker CLI, so a deploy needs
 * `push`: a repository the image is pushed to and bunny.net pulls it from.
 * bunny.net's own registry does not accept an account API key. A public
 * repository on Docker Hub or GitHub Container Registry needs nothing
 * more; for a private one, or another host, also pass `registry`. A change
 * to the app is a rolling update of the container (about 50 to 100
 * seconds); the container bills while it runs, with one instance by
 * default.
 *
 * `@alchemy.run/frontend-frameworks` must be installed in your project.
 * During `alchemy dev` the site is `next dev` and no bunny.net resources
 * are created.
 *
 * ### Creating Next.js sites
 * **Example:** A Next.js app with its image on GitHub Container Registry
 * ```typescript
 * const site = yield* Bunny.Website.Nextjs("Web", {
 *   rootDir: "./app",
 *   push: { repository: "ghcr.io/acme/web" },
 * });
 * // site.url → "https://<name>.b-cdn.net"
 * ```
 *
 * **Example:** A private repository on another registry
 * ```typescript
 * const token = yield* Config.redacted("REGISTRY_TOKEN");
 * const registry = yield* Bunny.Containers.Registry("Images", {
 *   type: "oci",
 *   hostName: "registry.example.com",
 *   userName: "deploy",
 *   password: token,
 * });
 * const site = yield* Bunny.Website.Nextjs("Web", {
 *   push: {
 *     repository: "registry.example.com/team/web",
 *     username: "deploy",
 *     password: token,
 *   },
 *   registry,
 * });
 * ```
 *
 * ### Server configuration
 * **Example:** Environment read by a page or a route handler
 * ```typescript
 * const apiKey = yield* Config.redacted("API_KEY");
 * const site = yield* Bunny.Website.Nextjs("Web", {
 *   push: { repository: "ghcr.io/acme/web" },
 *   // variables of the container; a Redacted one stays secret in state
 *   env: { GREETING: "Hello from Next.js!", API_KEY: apiKey },
 * });
 * ```
 *
 * **Example:** Two instances in two regions
 * ```typescript
 * const site = yield* Bunny.Website.Nextjs("Web", {
 *   push: { repository: "ghcr.io/acme/web" },
 *   container: { regions: ["DE", "NY"], autoscaling: { min: 2, max: 4 } },
 * });
 * ```
 *
 * ### Custom domains
 * **Example:** A hostname in a bunny.net DNS zone
 * ```typescript
 * const site = yield* Bunny.Website.Nextjs("Web", {
 *   push: { repository: "ghcr.io/acme/web" },
 *   domain: { name: "www.example.com", dns: Bunny.DNS.Adapter() },
 * });
 * ```
 *
 * @resource
 * @product Website
 */
export const Nextjs = (id: string, props: NextjsProps = {}) =>
  makeFrameworkSite(id, props, {
    name: "Nextjs",
    framework: NEXTJS_BUNNY_FRAMEWORK_SPECIFIER,
    target: NEXTJS_BUNNY_FRAMEWORK_SPECIFIER,
    container: {
      middleware: ".next/alchemy-bunny-middleware.mjs",
      files: "next",
      install: ["next", "react", "react-dom"],
    },
  }).pipe(Namespace.push(id));
