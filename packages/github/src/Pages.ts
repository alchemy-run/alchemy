import * as Repos from "@distilled.cloud/github/repos";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import { withBaseUrl, gitHubBaseUrlChanged } from "./BaseUrl.ts";
import type * as GitHub from "./Providers.ts";

/**
 * The branch and directory a `legacy` Pages site publishes from.
 */
export interface PagesSource {
  /**
   * The branch that holds the site's files (e.g. `main` or `gh-pages`).
   */
  branch: string;

  /**
   * The directory in `branch` that holds the site's files.
   * @default "/"
   */
  path?: "/" | "/docs";
}

export interface PagesProps {
  /**
   * Repository owner (user or organization).
   */
  owner: string;

  /**
   * Repository name.
   */
  repository: string;

  /**
   * How the site is built:
   * - `legacy` — GitHub builds the site from `source` on every push.
   * - `workflow` — a GitHub Actions workflow in the repository builds and
   *   deploys the site.
   *
   * When omitted, GitHub's current value is kept (a new site defaults to
   * `legacy`, which needs `source`).
   */
  buildType?: "legacy" | "workflow";

  /**
   * The branch and directory a `legacy` site publishes from. Ignored by
   * GitHub for `workflow` sites.
   */
  source?: PagesSource;

  /**
   * Custom domain for the site (e.g. `docs.example.com`). Configure the
   * domain's DNS separately. When omitted, GitHub's current value is kept.
   */
  cname?: string;

  /**
   * Whether the site is served over HTTPS only. GitHub can enforce HTTPS
   * only once it has issued a certificate for the domain. When omitted,
   * GitHub's current value is kept.
   */
  httpsEnforced?: boolean;

  /**
   * Override the GitHub host or API base URL for this resource only (e.g.
   * `github.example.com` for GitHub Enterprise). Falls back to
   * `GitHub.providers({ baseUrl })`, then to the host resolved by the auth
   * provider. Changing it replaces the resource.
   */
  baseUrl?: string;
}

export interface Pages extends Resource<
  "GitHub.Pages",
  PagesProps,
  {
    /**
     * API URL of the Pages site.
     */
    url: string;

    /**
     * URL the site is served from (e.g. `https://my-org.github.io/my-repo/`).
     * GitHub may not report it until the first build.
     */
    htmlUrl: string | undefined;

    /**
     * Status of the most recent build, `undefined` before the first one.
     */
    status: "built" | "building" | "errored" | undefined;

    /**
     * How the site is built.
     */
    buildType: "legacy" | "workflow" | undefined;

    /**
     * The branch and directory the site publishes from.
     */
    source: { branch: string; path: string } | undefined;

    /**
     * The site's custom domain, `undefined` when it has none.
     */
    cname: string | undefined;

    /**
     * Whether the site is served over HTTPS only.
     */
    httpsEnforced: boolean | undefined;
  },
  never,
  GitHub.Providers
> {}

/**
 * A repository's GitHub Pages site.
 *
 * `Pages` turns on GitHub Pages for a repository and converges its build
 * type, source, custom domain, and HTTPS setting on every deploy. Settings
 * you omit keep GitHub's current value. Changing `owner`, `repository`, or
 * `baseUrl` replaces the site. Deleting the resource unpublishes the site;
 * the repository and its files are untouched.
 * A site that already exists outside this stack is taken over only
 * with `--adopt`.
 *
 * On a free plan, Pages works only on public repositories.
 *
 * ### Publishing from a Branch
 * **Example:** Publish the `docs` Directory of `main`
 * ```typescript
 * const site = yield* GitHub.Pages("docs", {
 *   owner: "my-org",
 *   repository: "my-repo",
 *   buildType: "legacy",
 *   source: { branch: "main", path: "/docs" },
 * });
 * ```
 *
 * ### Publishing from GitHub Actions
 * **Example:** Build the Site with a Workflow
 * The repository's workflow deploys with `actions/deploy-pages`.
 * ```typescript
 * yield* GitHub.Pages("site", {
 *   owner: "my-org",
 *   repository: "my-repo",
 *   buildType: "workflow",
 * });
 * ```
 *
 * ### Custom Domain
 * **Example:** Serve the Site from Your Own Domain over HTTPS
 * ```typescript
 * yield* GitHub.Pages("site", {
 *   owner: "my-org",
 *   repository: "my-repo",
 *   buildType: "workflow",
 *   cname: "docs.example.com",
 *   httpsEnforced: true,
 * });
 * ```
 *
 * ### Wiring with a Repository
 * **Example:** Create a Repository and Publish It
 * ```typescript
 * const repo = yield* GitHub.Repository("site", {
 *   owner: "my-org",
 *   name: "site",
 *   visibility: "public",
 *   autoInit: true,
 * });
 *
 * const pages = yield* GitHub.Pages("site", {
 *   owner: "my-org",
 *   repository: repo.name!,
 *   source: { branch: repo.defaultBranch },
 * });
 * ```
 *
 * @resource
 * @product Pages
 */
export const Pages = Resource<Pages>("GitHub.Pages");

export const PagesProvider = () =>
  Provider.succeed(Pages, {
    diff: Effect.fn(function* ({ news, olds }) {
      if (!isResolved(news)) return;
      if (olds === undefined) return;
      if (
        news.owner.toLowerCase() !== olds.owner.toLowerCase() ||
        news.repository.toLowerCase() !== olds.repository.toLowerCase() ||
        (yield* gitHubBaseUrlChanged(olds, news))
      ) {
        return { action: "replace" };
      }
    }),

    read: Effect.fn(
      function* ({ olds, output }) {
        const page = yield* getPage(olds);
        if (page === undefined) return undefined;
        // With no state, the site was published outside this stack: take it
        // over only with `--adopt`, since destroying it unpublishes the site.
        return output === undefined ? Unowned(attrsOf(page)) : attrsOf(page);
      },
      (effect, { olds }) => effect.pipe(withBaseUrl(olds.baseUrl)),
    ),

    reconcile: Effect.fn(
      function* ({ news }) {
        const repo = { owner: news.owner, repo: news.repository };

        // Observe
        let observed = yield* getPage(news);

        // Ensure — a 409 means another deploy enabled Pages first; re-observe.
        if (observed === undefined) {
          observed = yield* Repos.createPagesSite({
            ...repo,
            build_type: news.buildType,
            source: news.source,
          }).pipe(Effect.catchTag("Conflict", () => getPage(news)));
        }
        if (observed === undefined) {
          return yield* new PagesSiteMissing({ owner: news.owner, repository: news.repository });
        }

        // Sync — send only the settings that are set and differ.
        const delta: Omit<Repos.UpdateInformationAboutPagesSiteRequest, "owner" | "repo"> = {};
        if (news.buildType !== undefined && news.buildType !== observed.build_type) {
          delta.build_type = news.buildType;
        }
        const buildType = news.buildType ?? observed.build_type;
        if (news.source !== undefined && buildType !== "workflow") {
          const path = news.source.path ?? "/";
          if (observed.source?.branch !== news.source.branch || observed.source.path !== path) {
            delta.source = { branch: news.source.branch, path };
          }
        }
        if (news.cname !== undefined && news.cname !== (observed.cname ?? undefined)) {
          delta.cname = news.cname;
        }
        if (news.httpsEnforced !== undefined && news.httpsEnforced !== observed.https_enforced) {
          delta.https_enforced = news.httpsEnforced;
        }
        if (Object.keys(delta).length > 0) {
          yield* Repos.updateInformationAboutPagesSite({ ...repo, ...delta });
          observed = (yield* getPage(news)) ?? observed;
        }

        return attrsOf(observed);
      },
      (effect, { news }) => effect.pipe(withBaseUrl(news.baseUrl)),
    ),

    // Unpublish the site. Already gone is success.
    delete: Effect.fn(
      function* ({ olds }) {
        yield* Repos.deletePagesSite({ owner: olds.owner, repo: olds.repository }).pipe(
          Effect.catchTag("NotFound", () => Effect.void),
        );
      },
      (effect, { olds }) => effect.pipe(withBaseUrl(olds.baseUrl)),
    ),
  });

export class PagesSiteMissing extends Data.TaggedError("PagesSiteMissing")<{
  readonly owner: string;
  readonly repository: string;
}> {
  override get message(): string {
    return `GitHub Pages site for ${this.owner}/${this.repository} is missing right after it was created`;
  }
}

const getPage = (props: { owner: string; repository: string }) =>
  Repos.getPages({ owner: props.owner, repo: props.repository }).pipe(
    Effect.catchTag("NotFound", () => Effect.undefined),
  );

const attrsOf = (page: Repos.Page) => ({
  url: page.url,
  htmlUrl: page.html_url,
  status: page.status ?? undefined,
  buildType: page.build_type ?? undefined,
  source:
    page.source === undefined ? undefined : { branch: page.source.branch, path: page.source.path },
  cname: page.cname ?? undefined,
  httpsEnforced: page.https_enforced,
});
