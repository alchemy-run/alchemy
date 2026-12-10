import * as Actions from "@distilled.cloud/github/actions";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import { gitHubBaseUrlChanged, withBaseUrl } from "./BaseUrl.ts";
import type * as GitHub from "./Providers.ts";

/**
 * Which actions and reusable workflows may run in a repository.
 *
 * - `all` — any action or reusable workflow
 * - `local_only` — only those defined in the repository (and, for a
 *   repository in an organization, the organization)
 * - `selected` — those allowed by `selectedActions`
 */
export type AllowedActions = "all" | "local_only" | "selected";

/**
 * The default permissions of the `GITHUB_TOKEN` a workflow run receives.
 */
export type DefaultWorkflowPermissions = "read" | "write";

/**
 * The actions and reusable workflows allowed when `allowedActions` is
 * `"selected"`.
 */
export interface SelectedActionsSettings {
  /**
   * Whether actions GitHub owns (e.g. everything under `actions/*`) are
   * allowed.
   */
  githubOwnedAllowed?: boolean;

  /**
   * Whether actions from GitHub Marketplace verified creators are allowed.
   */
  verifiedAllowed?: boolean;

  /**
   * Patterns of other actions and reusable workflows to allow, such as
   * `monalisa/octocat@*`, `monalisa/octocat@v2` or `monalisa/*`. GitHub
   * applies patterns only on public repositories.
   */
  patternsAllowed?: string[];
}

export interface ActionsPermissionsProps {
  /**
   * Repository owner (user or organization). Changing it replaces the
   * resource.
   */
  owner: string;

  /**
   * Repository name. Changing it replaces the resource.
   */
  repository: string;

  /**
   * Whether GitHub Actions is enabled for the repository. Left as it is
   * when omitted.
   */
  enabled?: boolean;

  /**
   * Which actions and reusable workflows may run. Left as it is when
   * omitted.
   */
  allowedActions?: AllowedActions;

  /**
   * Whether workflows must reference actions by full commit SHA. Left as it
   * is when omitted.
   */
  shaPinningRequired?: boolean;

  /**
   * The actions and reusable workflows to allow. Valid only when the
   * repository's `allowedActions` is `"selected"`. Each field omitted is
   * left as it is.
   */
  selectedActions?: SelectedActionsSettings;

  /**
   * The default permissions of the `GITHUB_TOKEN` in workflow runs. Left as
   * it is when omitted. An organization can forbid `"write"`, in which case
   * the deploy fails with `WorkflowPermissionsRestrictedByOrganization`.
   */
  defaultWorkflowPermissions?: DefaultWorkflowPermissions;

  /**
   * Whether GitHub Actions may create and approve pull requests. Left as it
   * is when omitted. An organization can forbid it, in which case GitHub
   * keeps it `false`.
   */
  canApprovePullRequestReviews?: boolean;

  /**
   * Override the GitHub host or API base URL for this resource only (e.g.
   * `github.example.com` for GitHub Enterprise). Falls back to
   * `GitHub.providers({ baseUrl })`, then to the host resolved by the auth
   * provider. Changing it replaces the resource.
   */
  baseUrl?: string;
}

export interface ActionsPermissionsAttributes {
  /**
   * Whether GitHub Actions is enabled for the repository.
   */
  enabled: boolean;

  /**
   * Which actions and reusable workflows may run. `undefined` while Actions
   * is disabled.
   */
  allowedActions: AllowedActions | undefined;

  /**
   * Whether workflows must reference actions by full commit SHA.
   */
  shaPinningRequired: boolean | undefined;

  /**
   * The allowed actions and reusable workflows. `undefined` unless
   * `allowedActions` is `"selected"`.
   */
  selectedActions:
    | {
        githubOwnedAllowed: boolean | undefined;
        verifiedAllowed: boolean | undefined;
        patternsAllowed: string[] | undefined;
      }
    | undefined;

  /**
   * The default permissions of the `GITHUB_TOKEN` in workflow runs.
   */
  defaultWorkflowPermissions: DefaultWorkflowPermissions;

  /**
   * Whether GitHub Actions may create and approve pull requests.
   */
  canApprovePullRequestReviews: boolean;
}

export interface ActionsPermissions extends Resource<
  "GitHub.ActionsPermissions",
  ActionsPermissionsProps,
  ActionsPermissionsAttributes,
  never,
  GitHub.Providers
> {}

/**
 * A repository's GitHub Actions permissions: whether Actions runs, which
 * actions and reusable workflows may run, and what the `GITHUB_TOKEN` of a
 * workflow run may do.
 *
 * Declare one per repository. Only the settings you set are managed: an
 * omitted prop leaves GitHub's current value alone, and a setting that
 * already matches is not written. The attributes report every setting as
 * GitHub has it. Changing `owner`, `repository` or `baseUrl` replaces the
 * resource.
 *
 * Deleting the resource leaves the repository's settings as they are; it
 * does not reset them to GitHub's defaults.
 *
 * ### Restricting Actions
 * **Example:** Allow Only Actions Defined in the Repository
 * ```typescript
 * yield* GitHub.ActionsPermissions("actions", {
 *   owner: "my-org",
 *   repository: "my-repo",
 *   allowedActions: "local_only",
 *   shaPinningRequired: true,
 * });
 * ```
 *
 * **Example:** Allow GitHub's Actions and an Allowlist
 * ```typescript
 * yield* GitHub.ActionsPermissions("actions", {
 *   owner: "my-org",
 *   repository: "my-repo",
 *   allowedActions: "selected",
 *   selectedActions: {
 *     githubOwnedAllowed: true,
 *     verifiedAllowed: false,
 *     patternsAllowed: ["my-org/*", "docker/build-push-action@*"],
 *   },
 * });
 * ```
 *
 * **Example:** Disable Actions
 * ```typescript
 * yield* GitHub.ActionsPermissions("actions", {
 *   owner: "my-org",
 *   repository: "my-repo",
 *   enabled: false,
 * });
 * ```
 *
 * ### Workflow Token Permissions
 * **Example:** Read-Only GITHUB_TOKEN
 * ```typescript
 * yield* GitHub.ActionsPermissions("actions", {
 *   owner: "my-org",
 *   repository: "my-repo",
 *   defaultWorkflowPermissions: "read",
 *   canApprovePullRequestReviews: false,
 * });
 * ```
 *
 * @resource
 * @product Actions
 */
export const ActionsPermissions = Resource<ActionsPermissions>("GitHub.ActionsPermissions");

/**
 * `selectedActions` was set while the repository's `allowedActions` is not
 * `"selected"`, where GitHub ignores it.
 */
export class SelectedActionsNotAllowed extends Data.TaggedError("SelectedActionsNotAllowed")<{
  readonly owner: string;
  readonly repository: string;
  readonly allowedActions: AllowedActions | undefined;
}> {
  override get message(): string {
    return `selectedActions on ${this.owner}/${this.repository} needs allowedActions "selected", but it is ${this.allowedActions === undefined ? "unset (Actions is disabled)" : `"${this.allowedActions}"`}`;
  }
}

export const ActionsPermissionsProvider = () =>
  Provider.succeed(ActionsPermissions, {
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
        return yield* observe(olds).pipe(Effect.catchTag("NotFound", () => Effect.undefined));
      },
      (effect, { olds }) => effect.pipe(withBaseUrl(olds.baseUrl)),
    ),

    reconcile: Effect.fn(
      function* ({ news }) {
        const repo = { owner: news.owner, repo: news.repository };

        // Repository permissions: one PUT carries `enabled` (required),
        // `allowed_actions` and `sha_pinning_required`; unset props keep
        // the observed value.
        const permissions = yield* Actions.getGithubActionsPermissionsRepository(repo);
        const enabled = news.enabled ?? permissions.enabled;
        const allowedActions = news.allowedActions ?? permissions.allowed_actions;
        const shaPinningRequired = news.shaPinningRequired ?? permissions.sha_pinning_required;
        // Validate before any write, so a rejected deploy changes nothing.
        if (news.selectedActions !== undefined && (!enabled || allowedActions !== "selected")) {
          return yield* new SelectedActionsNotAllowed({
            owner: news.owner,
            repository: news.repository,
            allowedActions: enabled ? allowedActions : undefined,
          });
        }
        if (
          (news.enabled !== undefined && news.enabled !== permissions.enabled) ||
          (news.allowedActions !== undefined &&
            news.allowedActions !== permissions.allowed_actions) ||
          (news.shaPinningRequired !== undefined &&
            news.shaPinningRequired !== permissions.sha_pinning_required)
        ) {
          yield* Actions.setGithubActionsPermissionsRepository({
            ...repo,
            enabled,
            ...(enabled && allowedActions !== undefined ? { allowed_actions: allowedActions } : {}),
            ...(shaPinningRequired !== undefined
              ? { sha_pinning_required: shaPinningRequired }
              : {}),
          });
        }

        // Selected actions: only meaningful under allowed_actions "selected".
        if (news.selectedActions !== undefined) {
          const desired = news.selectedActions;
          const observed = yield* Actions.getAllowedActionsRepository(repo);
          const github_owned_allowed = desired.githubOwnedAllowed ?? observed.github_owned_allowed;
          const verified_allowed = desired.verifiedAllowed ?? observed.verified_allowed;
          const patterns_allowed = desired.patternsAllowed ?? observed.patterns_allowed;
          if (
            github_owned_allowed !== observed.github_owned_allowed ||
            verified_allowed !== observed.verified_allowed ||
            !sameList(patterns_allowed, observed.patterns_allowed)
          ) {
            yield* Actions.setAllowedActionsRepository({
              ...repo,
              github_owned_allowed,
              verified_allowed,
              patterns_allowed,
            });
          }
        }

        // Default workflow permissions of the GITHUB_TOKEN.
        if (
          news.defaultWorkflowPermissions !== undefined ||
          news.canApprovePullRequestReviews !== undefined
        ) {
          const observed =
            yield* Actions.getGithubActionsDefaultWorkflowPermissionsRepository(repo);
          const default_workflow_permissions =
            news.defaultWorkflowPermissions ?? observed.default_workflow_permissions;
          const can_approve_pull_request_reviews =
            news.canApprovePullRequestReviews ?? observed.can_approve_pull_request_reviews;
          if (
            default_workflow_permissions !== observed.default_workflow_permissions ||
            can_approve_pull_request_reviews !== observed.can_approve_pull_request_reviews
          ) {
            yield* Actions.setGithubActionsDefaultWorkflowPermissionsRepository({
              ...repo,
              default_workflow_permissions,
              can_approve_pull_request_reviews,
            });
          }
        }

        return yield* observe(news);
      },
      (effect, { news }) => effect.pipe(withBaseUrl(news.baseUrl)),
    ),

    // The settings are the repository's, not ours: deleting the resource
    // stops managing them and leaves them as they are.
    delete: () => Effect.void,
  });

const sameList = (a: readonly string[] | undefined, b: readonly string[] | undefined) => {
  const left = [...(a ?? [])].sort();
  const right = [...(b ?? [])].sort();
  return left.length === right.length && left.every((value, i) => value === right[i]);
};

const observe = Effect.fn(function* (props: { owner: string; repository: string }) {
  const repo = { owner: props.owner, repo: props.repository };
  const permissions = yield* Actions.getGithubActionsPermissionsRepository(repo);
  const allowedActions = permissions.enabled ? permissions.allowed_actions : undefined;
  const selected =
    allowedActions === "selected" ? yield* Actions.getAllowedActionsRepository(repo) : undefined;
  const workflow = yield* Actions.getGithubActionsDefaultWorkflowPermissionsRepository(repo);
  return {
    enabled: permissions.enabled,
    allowedActions,
    shaPinningRequired: permissions.sha_pinning_required,
    selectedActions:
      selected === undefined
        ? undefined
        : {
            githubOwnedAllowed: selected.github_owned_allowed,
            verifiedAllowed: selected.verified_allowed,
            patternsAllowed: selected.patterns_allowed,
          },
    defaultWorkflowPermissions: workflow.default_workflow_permissions,
    canApprovePullRequestReviews: workflow.can_approve_pull_request_reviews,
  } satisfies ActionsPermissionsAttributes;
});
