import * as Repos from "@distilled.cloud/github/repos";
import { Unowned } from "alchemy/AdoptPolicy";
import { deepEqual, isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { withBaseUrl, gitHubBaseUrlChanged } from "./BaseUrl.ts";
import {
  bypassActorsOf,
  rulesetAttrsOf as attrsOf,
  rulesetDrifted,
  rulesOf,
  type RulesetBypassActor,
  type RulesetRules,
} from "./internal/Rules.ts";
import type * as GitHub from "./Providers.ts";

export interface RulesetProps extends RulesetRules {
  /**
   * Repository owner — a user or organization login.
   */
  owner: string;

  /**
   * Repository name.
   */
  repository: string;

  /**
   * Ruleset name. The name is displayed in the GitHub UI and can be updated.
   */
  name: string;

  /**
   * The enforcement level of the ruleset. Can be `disabled`, `active`, or
   * `evaluate` (log-only mode).
   * @default "active"
   */
  enforcement?: "disabled" | "active" | "evaluate";

  /**
   * Whether the ruleset targets branches or tags.
   * @default "branch"
   */
  target?: "branch" | "tag";

  /**
   * Conditions for targeting refs. When omitted, applies to all refs of the
   * target type.
   */
  conditions?: {
    /**
     * Ref patterns to include (e.g. `["refs/heads/main", "refs/heads/release/*"]`).
     * Supports glob patterns.
     */
    include?: string[];

    /**
     * Ref patterns to exclude (e.g. `["refs/heads/dev/*"]`).
     * Supports glob patterns.
     */
    exclude?: string[];
  };

  /**
   * Actors allowed to bypass the ruleset. Omit to allow no bypasses.
   */
  bypassActors?: RulesetBypassActor[];

  /**
   * Override the GitHub host or API base URL for this resource only (e.g.
   * `github.example.com` for GitHub Enterprise). Falls back to
   * `GitHub.providers({ baseUrl })`, then to the host resolved by the auth
   * provider. Changing it replaces the resource — the same name on a
   * different GitHub instance is a different physical resource.
   */
  baseUrl?: string;
}

/**
 * Props as persisted before the rules moved from a nested `rules` object to
 * the top level. Only previously deployed state can still have this shape.
 */
type PersistedRulesetProps = RulesetProps & {
  rules?: Pick<
    RulesetProps,
    | "requiredStatusChecks"
    | "requiredSignatures"
    | "pullRequest"
    | "creation"
    | "update"
    | "deletion"
    | "requiredLinearHistory"
    | "nonFastForward"
    | "mergeQueue"
  >;
};

/**
 * Lifts the rules of persisted props out of the legacy nested `rules` object.
 */
const upgradeProps = ({ rules, ...props }: PersistedRulesetProps): RulesetProps => ({
  ...rules,
  ...props,
});

export interface Ruleset extends Resource<
  "GitHub.Ruleset",
  RulesetProps,
  {
    /**
     * Numeric GitHub ruleset ID.
     */
    rulesetId: number;

    /**
     * GraphQL node ID of the ruleset, when returned by GitHub.
     */
    nodeId: string | undefined;

    /**
     * The ruleset name.
     */
    name: string;

    /**
     * ISO-8601 timestamp of when the ruleset was created.
     */
    createdAt: string | undefined;

    /**
     * ISO-8601 timestamp of the last update.
     */
    updatedAt: string | undefined;
  },
  never,
  GitHub.Providers,
  RulesetLookup
> {}

/**
 * Props for {@link Ruleset.lookup}: find a repository ruleset this
 * stack doesn't manage by its repository and id.
 */
export interface RulesetLookup {
  /** Repository owner (user or organization). */
  owner: string;
  /** Repository name. */
  repository: string;
  /** Ruleset id. */
  rulesetId: number;
  /**
   * GitHub Enterprise Server URL.
   * @default `https://github.com`
   */
  baseUrl?: string;
}

/**
 * A GitHub repository ruleset.
 *
 * `Ruleset` manages branch and tag protection rules at the repository level.
 * Rulesets replace the legacy branch protection API with a more flexible
 * system that can target multiple branches or tags with a single ruleset.
 *
 * Rulesets default to **retain** on removal — destroying the stack does NOT
 * delete the ruleset on GitHub, protecting production branches from
 * accidental removal. Opt in to actual deletion by wrapping the resource in
 * {@link destroy}() from `alchemy/RemovalPolicy`.
 *
 * Authentication is resolved via the GitHub `Credentials` service supplied by
 * `GitHub.providers()` (env, stored PAT, `gh` CLI, or OAuth). The token needs
 * `repo` scope, or repository Administration write permission for a
 * fine-grained token. Ruleset deletion does not require `delete_repo`.
 *
 * ### Creating a Ruleset
 * **Example:** Protect Main Branch
 * ```typescript
 * yield* GitHub.Ruleset("main-protection", {
 *   owner: "my-org",
 *   repository: "my-repo",
 *   name: "main protection",
 *   target: "branch",
 *   conditions: {
 *     include: ["refs/heads/main"],
 *   },
 *   nonFastForward: true,
 *   deletion: true,
 *   requiredLinearHistory: true,
 * })
 * ```
 *
 * **Example:** Require PR Reviews
 * ```typescript
 * yield* GitHub.Ruleset("pr-reviews", {
 *   owner: "my-org",
 *   repository: "my-repo",
 *   name: "require reviews",
 *   target: "branch",
 *   conditions: {
 *     include: ["refs/heads/main", "refs/heads/release/*"],
 *   },
 *   pullRequest: {
 *     requiredApprovingReviewCount: 2,
 *     requireCodeOwnerReview: true,
 *     dismissStaleReviewsOnPush: true,
 *     requiredReviewThreadResolution: true,
 *   },
 * })
 * ```
 *
 * ### Status Checks
 * **Example:** Require CI to Pass
 * ```typescript
 * yield* GitHub.Ruleset("ci-checks", {
 *   owner: "my-org",
 *   repository: "my-repo",
 *   name: "CI required",
 *   target: "branch",
 *   conditions: {
 *     include: ["refs/heads/main"],
 *   },
 *   requiredStatusChecks: {
 *     checks: [
 *       { context: "ci/test" },
 *       { context: "ci/lint" },
 *     ],
 *     strictRequiredStatusChecksPolicy: true,
 *   },
 * })
 * ```
 *
 * ### Merge Queue
 * GitHub only supports merge queues on branch rulesets in
 * organization-owned repositories.
 *
 * **Example:** Merge Through a Squash Merge Queue
 * ```typescript
 * yield* GitHub.Ruleset("merge-queue", {
 *   owner: "my-org",
 *   repository: "my-repo",
 *   name: "Merge queue",
 *   conditions: {
 *     include: ["~DEFAULT_BRANCH"],
 *   },
 *   mergeQueue: {
 *     mergeMethod: "SQUASH",
 *     groupingStrategy: "ALLGREEN",
 *     maxEntriesToBuild: 2,
 *     maxEntriesToMerge: 1,
 *     minEntriesToMergeWaitMinutes: 1,
 *   },
 * })
 * ```
 *
 * ### Copilot Code Review
 * Request a Copilot review on every pull request into matching branches.
 * Tune how Copilot reviews with {@link CopilotCodeReview}.
 *
 * **Example:** Review Every Push to Main
 * ```typescript
 * yield* GitHub.Ruleset("copilot-review", {
 *   owner: "my-org",
 *   repository: "my-repo",
 *   name: "Copilot review",
 *   conditions: {
 *     include: ["~DEFAULT_BRANCH"],
 *   },
 *   copilotCodeReview: {
 *     reviewOnPush: true,
 *     reviewDraftPullRequests: false,
 *   },
 * })
 * ```
 *
 * ### Bypass Actors
 * **Example:** Allow Admins to Bypass
 * ```typescript
 * yield* GitHub.Ruleset("protected-with-bypass", {
 *   owner: "my-org",
 *   repository: "my-repo",
 *   name: "protected with bypass",
 *   target: "branch",
 *   conditions: {
 *     include: ["refs/heads/main"],
 *   },
 *   bypassActors: [
 *     { actorType: "RepositoryRole", actorId: 5 },
 *   ],
 *   nonFastForward: true,
 * })
 * ```
 *
 * **Example:** Allow Deploy Keys to Bypass
 * ```typescript
 * yield* GitHub.Ruleset("deploy-key-bypass", {
 *   owner: "my-org",
 *   repository: "my-repo",
 *   name: "deploy key bypass",
 *   target: "branch",
 *   conditions: {
 *     include: ["refs/heads/main"],
 *   },
 *   bypassActors: [{ actorType: "DeployKey" }],
 *   update: true,
 * })
 * ```
 *
 * ### Adopting an Existing Ruleset
 * Ruleset names are unique per repository. A ruleset that already exists
 * with the same name is foreign until you opt in with `adopt(true)` or
 * `--adopt`; adoption then converges it to the declared props in place.
 *
 * **Example:** Take over a ruleset created in the GitHub UI
 * ```typescript
 * import { adopt } from "alchemy/AdoptPolicy";
 *
 * yield* GitHub.Ruleset("main-protection", {
 *   owner: "my-org",
 *   repository: "my-repo",
 *   name: "main protection",
 *   conditions: {
 *     include: ["~DEFAULT_BRANCH"],
 *   },
 *   deletion: true,
 *   nonFastForward: true,
 * }).pipe(adopt(true))
 * ```
 *
 * ### Looking up an existing ruleset
 * `Ruleset.lookup` references a ruleset Alchemy doesn't manage (created on
 * GitHub or by another stack). It is read during plan/deploy, never created,
 * updated or deleted.
 *
 * **Example:** Reference an existing ruleset
 * ```typescript
 * const main = GitHub.Ruleset.lookup({ owner: "alchemy-run", repository: "alchemy", rulesetId: 1234 });
 * ```
 *
 * @resource
 * @product Repository
 */
export const Ruleset = Resource<Ruleset>("GitHub.Ruleset", {
  defaultRemovalPolicy: "retain",
});

export const RulesetProvider = () =>
  Provider.succeed(Ruleset, {
    stables: ["rulesetId", "nodeId"],

    diff: Effect.fn(function* ({ news, olds: persisted }) {
      if (!isResolved(news)) return;
      if (persisted === undefined) return;
      const olds = upgradeProps(persisted);
      if (
        news.owner !== olds.owner ||
        news.repository !== olds.repository ||
        (yield* gitHubBaseUrlChanged(olds, news))
      ) {
        return { action: "replace" };
      }
      // State persisted with nested rules declares the same ruleset as the
      // top-level rules it upgrades to.
      if ("rules" in persisted && deepEqual(olds, news, { stripNullish: true })) {
        return { action: "noop" };
      }
    }),

    lookup: Effect.fn(
      function* ({ owner, repository, rulesetId, baseUrl }) {
        const observed = yield* getRuleset({ owner, repository, baseUrl }, rulesetId);
        return observed === undefined ? undefined : attrsOf(observed);
      },
      (effect, { baseUrl }) => effect.pipe(withBaseUrl(baseUrl)),
    ),

    reconcile: Effect.fn(
      function* ({ news, output }) {
        let observed = output === undefined ? undefined : yield* getRuleset(news, output.rulesetId);

        const rules = rulesOf(news);

        const conditions = {
          ref_name: {
            include: news.conditions?.include ?? ["~ALL"],
            exclude: news.conditions?.exclude ?? [],
          },
        };

        const desired = {
          name: news.name,
          target: news.target ?? "branch",
          enforcement: news.enforcement ?? "active",
          bypass_actors: bypassActorsOf(news.bypassActors),
          conditions,
          rules,
        } satisfies Omit<Repos.CreateRepoRulesetRequest, "owner" | "repo">;

        if (observed === undefined) {
          observed = yield* Repos.createRepoRuleset({
            owner: news.owner,
            repo: news.repository,
            ...desired,
          });
        }

        if (rulesetDrifted(observed, desired)) {
          const rulesetId = observed.id;
          observed = yield* Repos.updateRepoRuleset({
            owner: news.owner,
            repo: news.repository,
            ruleset_id: rulesetId,
            ...desired,
          });
        }

        return attrsOf(observed);
      },
      (effect, { news }) => effect.pipe(withBaseUrl(news.baseUrl)),
    ),

    read: Effect.fn(
      function* ({ olds, output }) {
        if (output !== undefined) {
          const observed = yield* getRuleset(olds, output.rulesetId);
          return observed === undefined ? undefined : attrsOf(observed);
        }
        const rulesets = yield* Stream.runCollect(
          Repos.getRepoRulesets.items({
            owner: olds.owner,
            repo: olds.repository,
            includes_parents: false,
            per_page: 100,
          }),
        ).pipe(Effect.catchTag("NotFound", () => Effect.succeed([])));
        const match = rulesets.find((ruleset) => ruleset.name === olds.name);
        if (match === undefined) return undefined;
        const observed = yield* getRuleset(olds, match.id);
        return observed === undefined ? undefined : Unowned(attrsOf(observed));
      },
      (effect, { olds }) => effect.pipe(withBaseUrl(olds.baseUrl)),
    ),

    list: Effect.fn(function* () {
      const repos = yield* Stream.runCollect(
        Repos.listForAuthenticatedUser.items({ per_page: 100 }),
      );
      const perRepo = yield* Effect.forEach(
        repos,
        (repo) =>
          Stream.runCollect(
            Repos.getRepoRulesets.items({
              owner: repo.owner.login,
              repo: repo.name,
              includes_parents: false,
              per_page: 100,
            }),
          ).pipe(
            Effect.map((rulesets) => rulesets.map(attrsOf)),
            Effect.catchTag(["Forbidden", "NotFound"], () => Effect.succeed([])),
          ),
        { concurrency: 10 },
      );
      return perRepo.flat();
    }),

    delete: Effect.fn(
      function* ({ olds, output }) {
        if (output?.rulesetId === undefined) return;
        yield* Repos.deleteRepoRuleset({
          owner: olds.owner,
          repo: olds.repository,
          ruleset_id: output.rulesetId,
        }).pipe(Effect.catchTag("NotFound", () => Effect.void));
      },
      (effect, { olds }) => effect.pipe(withBaseUrl(olds.baseUrl)),
    ),
  });

const getRuleset = Effect.fn(
  function* (props: Pick<RulesetProps, "owner" | "repository" | "baseUrl">, rulesetId: number) {
    return yield* Repos.getRepoRuleset({
      owner: props.owner,
      repo: props.repository,
      ruleset_id: rulesetId,
    }).pipe(Effect.catchTag("NotFound", () => Effect.undefined));
  },
  (effect, props) => effect.pipe(withBaseUrl(props.baseUrl)),
);
