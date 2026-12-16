import type * as Repos from "@distilled.cloud/github/repos";
import { deepEqual } from "alchemy/Diff";

/**
 * An actor allowed to bypass a ruleset.
 */
export interface RulesetBypassActor {
  /**
   * The type of actor that can bypass the ruleset.
   */
  actorType: "RepositoryRole" | "Team" | "Integration" | "OrganizationAdmin" | "User";

  /**
   * The ID of the actor (role ID, team ID, integration ID, or user ID).
   * RepositoryRole IDs are 2 for write, 4 for maintain, and 5 for admin.
   */
  actorId?: number;

  /**
   * Whether the actor can always bypass or only through pull requests.
   * @default "always"
   */
  bypassMode?: "always" | "pull_request";
}

/**
 * The rules a repository or organization ruleset can enforce. Each rule is
 * enabled by setting its prop; an omitted rule is not part of the ruleset.
 */
export interface RulesetRules {
  /**
   * Require status checks to pass before merging.
   */
  requiredStatusChecks?: {
    /**
     * Status checks that must pass. Each entry is a context name or
     * integration ID.
     */
    checks: Array<{
      /**
       * The status check context name.
       */
      context: string;

      /**
       * Optional integration ID.
       */
      integrationId?: number;
    }>;

    /**
     * Whether to require branches to be up to date before merging.
     * @default false
     */
    strictRequiredStatusChecksPolicy?: boolean;
  };

  /**
   * Require commits to be signed.
   */
  requiredSignatures?: boolean;

  /**
   * Require pull request before merging.
   */
  pullRequest?: {
    /**
     * Number of required approving reviews.
     */
    requiredApprovingReviewCount?: number;

    /**
     * Dismiss stale reviews when new commits are pushed.
     */
    dismissStaleReviewsOnPush?: boolean;

    /**
     * Require review from code owners.
     */
    requireCodeOwnerReview?: boolean;

    /**
     * Require approval of the most recent reviewable push.
     */
    requireLastPushApproval?: boolean;

    /**
     * Required review thread resolution.
     */
    requiredReviewThreadResolution?: boolean;

    /**
     * Merge methods allowed for pull requests. GitHub allows all three when omitted.
     */
    allowedMergeMethods?: Array<"merge" | "squash" | "rebase">;

    /**
     * Require another approval for changes pushed by someone other than the commit author.
     * @default true
     */
    requireExtraApprovalForUnattributedChanges?: boolean;
  };

  /**
   * Prevent creation of matching refs.
   */
  creation?: boolean;

  /**
   * Prevent updates to matching refs.
   */
  update?: boolean;

  /**
   * Prevent deletion of matching refs.
   */
  deletion?: boolean;

  /**
   * Require linear history.
   */
  requiredLinearHistory?: boolean;

  /**
   * Prevent force pushes.
   */
  nonFastForward?: boolean;

  /**
   * Require pull requests to merge through a merge queue. Only applies to
   * branch rulesets in organization-owned repositories.
   */
  mergeQueue?: {
    /**
     * Method used to merge the queued pull requests.
     * @default "MERGE"
     */
    mergeMethod?: "MERGE" | "SQUASH" | "REBASE";

    /**
     * `ALLGREEN` requires every entry's checks to pass; `HEADGREEN` only
     * requires the checks of the group's head commit.
     * @default "ALLGREEN"
     */
    groupingStrategy?: "ALLGREEN" | "HEADGREEN";

    /**
     * Maximum number of queued pull requests building at the same time.
     * @default 5
     */
    maxEntriesToBuild?: number;

    /**
     * Minimum number of pull requests merged together in a group.
     * @default 1
     */
    minEntriesToMerge?: number;

    /**
     * Maximum number of pull requests merged together in a group.
     * @default 5
     */
    maxEntriesToMerge?: number;

    /**
     * Minutes to wait for `minEntriesToMerge` pull requests after the first
     * one is queued before merging a smaller group.
     * @default 5
     */
    minEntriesToMergeWaitMinutes?: number;

    /**
     * Minutes to wait for a required status check before treating it as failed.
     * @default 60
     */
    checkResponseTimeoutMinutes?: number;
  };

  /**
   * Request a Copilot code review automatically on new pull requests, when
   * the author has access to Copilot code review. `{}` requests one review
   * when a pull request is opened or marked ready for review.
   */
  copilotCodeReview?: {
    /**
     * Review each new push to the pull request, not only the first one.
     * @default false
     */
    reviewOnPush?: boolean;

    /**
     * Review draft pull requests before they are marked ready for review.
     * @default false
     */
    reviewDraftPullRequests?: boolean;
  };
}

/**
 * A rule both repository and organization rulesets accept.
 */
type SharedRule =
  | Repos.RepositoryRuleCreation
  | Repos.RepositoryRuleUpdate
  | Repos.RepositoryRuleDeletion
  | Repos.RepositoryRuleRequiredLinearHistory
  | Repos.RepositoryRuleRequiredSignatures
  | Repos.RepositoryRulePullRequest
  | Repos.RepositoryRuleRequiredStatusChecks
  | Repos.RepositoryRuleNonFastForward
  | Repos.RepositoryRuleCopilotCodeReview;

/**
 * The API rules for the rules set in `rules`, with GitHub's defaults filled
 * in so they compare equal to what GitHub returns.
 */
export const rulesOf = (
  rules: RulesetRules,
): Array<SharedRule | Repos.RepositoryRuleMergeQueue> => {
  const out: Array<SharedRule | Repos.RepositoryRuleMergeQueue> = [];

  if (rules.creation) {
    out.push({ type: "creation" });
  }
  if (rules.update) {
    out.push({
      type: "update",
      parameters: { update_allows_fetch_and_merge: false },
    });
  }
  if (rules.deletion) {
    out.push({ type: "deletion" });
  }
  if (rules.nonFastForward) {
    out.push({ type: "non_fast_forward" });
  }
  if (rules.requiredLinearHistory) {
    out.push({ type: "required_linear_history" });
  }
  if (rules.requiredSignatures) {
    out.push({ type: "required_signatures" });
  }
  if (rules.pullRequest) {
    const pullRequest = rules.pullRequest;
    // `require_extra_approval_for_unattributed_changes` is accepted by the API but missing
    // from its OpenAPI description, so it is added outside the typed literal.
    const parameters = {
      required_approving_review_count: pullRequest.requiredApprovingReviewCount ?? 0,
      dismiss_stale_reviews_on_push: pullRequest.dismissStaleReviewsOnPush ?? false,
      require_code_owner_review: pullRequest.requireCodeOwnerReview ?? false,
      require_last_push_approval: pullRequest.requireLastPushApproval ?? false,
      required_review_thread_resolution: pullRequest.requiredReviewThreadResolution ?? false,
      ...(pullRequest.allowedMergeMethods !== undefined && {
        allowed_merge_methods: pullRequest.allowedMergeMethods,
      }),
      ...(pullRequest.requireExtraApprovalForUnattributedChanges !== undefined && {
        require_extra_approval_for_unattributed_changes:
          pullRequest.requireExtraApprovalForUnattributedChanges,
      }),
    };
    out.push({ type: "pull_request", parameters });
  }
  if (rules.mergeQueue) {
    const mergeQueue = rules.mergeQueue;
    out.push({
      type: "merge_queue",
      parameters: {
        merge_method: mergeQueue.mergeMethod ?? "MERGE",
        grouping_strategy: mergeQueue.groupingStrategy ?? "ALLGREEN",
        max_entries_to_build: mergeQueue.maxEntriesToBuild ?? 5,
        min_entries_to_merge: mergeQueue.minEntriesToMerge ?? 1,
        max_entries_to_merge: mergeQueue.maxEntriesToMerge ?? 5,
        min_entries_to_merge_wait_minutes: mergeQueue.minEntriesToMergeWaitMinutes ?? 5,
        check_response_timeout_minutes: mergeQueue.checkResponseTimeoutMinutes ?? 60,
      },
    });
  }
  if (rules.requiredStatusChecks) {
    out.push({
      type: "required_status_checks",
      parameters: {
        required_status_checks: rules.requiredStatusChecks.checks.map((check) => ({
          context: check.context,
          integration_id: check.integrationId,
        })),
        strict_required_status_checks_policy:
          rules.requiredStatusChecks.strictRequiredStatusChecksPolicy ?? false,
      },
    });
  }
  if (rules.copilotCodeReview) {
    out.push({
      type: "copilot_code_review",
      parameters: {
        review_on_push: rules.copilotCodeReview.reviewOnPush ?? false,
        review_draft_pull_requests: rules.copilotCodeReview.reviewDraftPullRequests ?? false,
      },
    });
  }

  return out;
};

/**
 * Whether a rule is one an organization ruleset accepts (every rule but the
 * merge queue).
 */
export const isOrgRule = (rule: SharedRule | Repos.RepositoryRuleMergeQueue): rule is SharedRule =>
  rule.type !== "merge_queue";

/**
 * The API bypass actors for `actors`.
 */
export const bypassActorsOf = (actors: RulesetBypassActor[] | undefined) =>
  (actors ?? []).map((actor) => ({
    actor_type: actor.actorType,
    actor_id: actor.actorId,
    bypass_mode: actor.bypassMode ?? "always",
  }));

/**
 * Rule parameters GitHub returns even at their defaults, which `rulesOf`
 * doesn't always send. Both sides of the drift comparison drop them when they
 * hold the default, so a ruleset that matches its props isn't written again,
 * while any other value still counts as drift.
 */
const returnedDefaults: Record<string, Record<string, unknown>> = {
  pull_request: {
    allowed_merge_methods: ["merge", "squash", "rebase"],
    require_extra_approval_for_unattributed_changes: true,
    required_reviewers: [],
    dismissal_restriction: { enabled: false, allowed_actors: [] },
  },
  required_status_checks: { do_not_enforce_on_create: false },
};

const withoutReturnedDefaults = (rule: { type: string; parameters?: object }) => {
  const defaults = returnedDefaults[rule.type];
  if (defaults === undefined || rule.parameters === undefined) return rule;
  return {
    ...rule,
    parameters: Object.fromEntries(
      Object.entries(rule.parameters).filter(
        ([key, value]) => !(key in defaults && deepEqual(value, defaults[key])),
      ),
    ),
  };
};

/**
 * Whether the observed ruleset differs from the desired request body.
 */
export const rulesetDrifted = (
  observed: Repos.RepositoryRuleset,
  desired: {
    name: string;
    target: string;
    enforcement: string;
    bypass_actors: unknown[];
    conditions: unknown;
    rules: Array<{ type: string; parameters?: object }>;
  },
) =>
  !deepEqual(
    {
      name: observed.name,
      target: observed.target,
      enforcement: observed.enforcement,
      bypass_actors: observed.bypass_actors ?? [],
      conditions: observed.conditions,
      rules: (observed.rules ?? []).map(withoutReturnedDefaults),
    },
    { ...desired, rules: desired.rules.map(withoutReturnedDefaults) },
  );

/**
 * The attributes both ruleset resources return.
 */
export const rulesetAttrsOf = (ruleset: {
  id: number;
  node_id?: string;
  name: string;
  created_at?: string;
  updated_at?: string;
}) => ({
  rulesetId: ruleset.id,
  nodeId: ruleset.node_id,
  name: ruleset.name,
  createdAt: ruleset.created_at,
  updatedAt: ruleset.updated_at,
});
