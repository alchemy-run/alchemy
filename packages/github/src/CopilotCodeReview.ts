import * as Copilot from "@distilled.cloud/github/copilot";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import { withBaseUrl, gitHubBaseUrlChanged } from "./BaseUrl.ts";
import type * as GitHub from "./Providers.ts";

export interface CopilotCodeReviewProps {
  /**
   * Repository owner (user or organization).
   */
  owner: string;

  /**
   * Repository name.
   */
  repository: string;

  /**
   * How much effort Copilot spends on a review. `inherit` clears the
   * repository's value so it follows the organization default. Only the
   * efforts GitHub lists in `availableReviewEfforts` are accepted.
   * Leaves GitHub's value alone when omitted.
   */
  reviewEffort?: "inherit" | "adaptive" | "lite" | "balanced" | "max";

  /**
   * Which review comment severities Copilot leaves out: `no_filter` keeps
   * every comment, `low` leaves out low-severity comments, and
   * `low_and_medium` leaves out low- and medium-severity comments.
   * Leaves GitHub's value alone when omitted.
   */
  severityFilter?: "no_filter" | "low" | "low_and_medium";

  /**
   * Whether reviews use the repository's custom instructions.
   * Leaves GitHub's value alone when omitted.
   */
  customInstructionsEnabled?: boolean;

  /**
   * Whether reviews can use MCP servers.
   * Leaves GitHub's value alone when omitted.
   */
  mcpEnabled?: boolean;

  /**
   * Whether reviews can search public repositories for context.
   * Leaves GitHub's value alone when omitted.
   */
  crossRepoContextEnabled?: boolean;

  /**
   * Override the GitHub host or API base URL for this resource only (e.g.
   * `github.example.com` for GitHub Enterprise). Falls back to
   * `GitHub.providers({ baseUrl })`, then to the host resolved by the auth
   * provider. Changing it replaces the resource.
   */
  baseUrl?: string;
}

export interface CopilotCodeReview extends Resource<
  "GitHub.CopilotCodeReview",
  CopilotCodeReviewProps,
  {
    /**
     * The review effort stored for the repository, or `undefined` when it
     * follows the organization default.
     */
    reviewEffort: string | undefined;

    /**
     * The review effort reviews use when neither the requester nor the pull
     * request chooses one.
     */
    effectiveReviewEffort: string;

    /**
     * The review efforts that can currently be set for this repository.
     */
    availableReviewEfforts: string[];

    /**
     * Which review comment severities Copilot leaves out.
     */
    severityFilter: string;

    /**
     * Whether reviews use the repository's custom instructions.
     */
    customInstructionsEnabled: boolean;

    /**
     * Whether reviews can use MCP servers.
     */
    mcpEnabled: boolean;

    /**
     * Whether reviews can search public repositories for context.
     */
    crossRepoContextEnabled: boolean;
  },
  never,
  GitHub.Providers
> {}

/**
 * A repository's Copilot code review settings.
 *
 * `CopilotCodeReview` tunes how Copilot reviews pull requests in one
 * repository: review effort, which comment severities to leave out, and
 * which context a review may use. It does not turn reviews on; request them
 * with the `copilotCodeReview` rule of a {@link Ruleset}.
 *
 * Only the props you set are applied; every other setting keeps its value
 * on GitHub. Removing the resource leaves the settings as they are on GitHub.
 *
 * The token needs `repo` scope, or repository Administration write
 * permission for a fine-grained token.
 *
 * ### Configuring Reviews
 * **Example:** Thorough Reviews Without Low-Severity Comments
 * ```typescript
 * yield* GitHub.CopilotCodeReview("copilot-review", {
 *   owner: "my-org",
 *   repository: "my-repo",
 *   reviewEffort: "max",
 *   severityFilter: "low",
 * })
 * ```
 *
 * **Example:** Request Reviews and Keep Them to the Repository
 * ```typescript
 * yield* GitHub.Ruleset("copilot-review-rule", {
 *   owner: "my-org",
 *   repository: "my-repo",
 *   name: "Copilot review",
 *   conditions: { include: ["~DEFAULT_BRANCH"] },
 *   copilotCodeReview: { reviewOnPush: true },
 * })
 *
 * yield* GitHub.CopilotCodeReview("copilot-review", {
 *   owner: "my-org",
 *   repository: "my-repo",
 *   mcpEnabled: false,
 *   crossRepoContextEnabled: false,
 * })
 * ```
 *
 * ### Following the Organization Default
 * **Example:** Clear the Repository's Review Effort
 * ```typescript
 * yield* GitHub.CopilotCodeReview("copilot-review", {
 *   owner: "my-org",
 *   repository: "my-repo",
 *   reviewEffort: "inherit",
 * })
 * ```
 *
 * @resource
 * @product Copilot
 */
export const CopilotCodeReview = Resource<CopilotCodeReview>("GitHub.CopilotCodeReview");

export const CopilotCodeReviewProvider = () =>
  Provider.succeed(CopilotCodeReview, {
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
      function* ({ olds }) {
        const observed = yield* getSettings(olds);
        return observed === undefined ? undefined : attrsOf(observed);
      },
      (effect, { olds }) => effect.pipe(withBaseUrl(olds.baseUrl)),
    ),

    reconcile: Effect.fn(
      function* ({ news }) {
        const scope = { owner: news.owner, repo: news.repository };
        const observed = yield* Copilot.getRepositoryCodeReviewSettings(scope);

        // Send only the settings that are set and differ from GitHub's.
        const configuredEffort = observed.review_effort.configured ?? "inherit";
        const delta = {
          ...(news.reviewEffort !== undefined &&
            news.reviewEffort !== configuredEffort && { review_effort: news.reviewEffort }),
          ...(news.severityFilter !== undefined &&
            news.severityFilter !== observed.severity_filter && {
              severity_filter: news.severityFilter,
            }),
          ...(news.customInstructionsEnabled !== undefined &&
            news.customInstructionsEnabled !== observed.custom_instructions_enabled && {
              custom_instructions_enabled: news.customInstructionsEnabled,
            }),
          ...(news.mcpEnabled !== undefined &&
            news.mcpEnabled !== observed.mcp_enabled && { mcp_enabled: news.mcpEnabled }),
          ...(news.crossRepoContextEnabled !== undefined &&
            news.crossRepoContextEnabled !== observed.cross_repo_context_enabled && {
              cross_repo_context_enabled: news.crossRepoContextEnabled,
            }),
        };
        if (Object.keys(delta).length === 0) return attrsOf(observed);

        const updated = yield* Copilot.updateRepositoryCodeReviewSettings({ ...scope, ...delta });
        return attrsOf(updated);
      },
      (effect, { news }) => effect.pipe(withBaseUrl(news.baseUrl)),
    ),

    // The settings belong to the repository; removing the resource leaves them as they are.
    delete: () => Effect.void,
  });

const getSettings = (props: CopilotCodeReviewProps) =>
  Copilot.getRepositoryCodeReviewSettings({
    owner: props.owner,
    repo: props.repository,
  }).pipe(Effect.catchTag("NotFound", () => Effect.undefined));

const attrsOf = (settings: Copilot.RepositoryCopilotCodeReviewSettings) => ({
  reviewEffort: settings.review_effort.configured ?? undefined,
  effectiveReviewEffort: settings.review_effort.effective,
  availableReviewEfforts: settings.available_review_efforts,
  severityFilter: settings.severity_filter,
  customInstructionsEnabled: settings.custom_instructions_enabled,
  mcpEnabled: settings.mcp_enabled,
  crossRepoContextEnabled: settings.cross_repo_context_enabled,
});
