import * as Repos from "@distilled.cloud/github/repos";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { withBaseUrl, gitHubBaseUrlChanged } from "./BaseUrl.ts";
import {
  bypassActorsOf,
  isOrgRule,
  rulesetAttrsOf as attrsOf,
  rulesetDrifted,
  rulesOf,
  type RulesetBypassActor,
  type RulesetRules,
} from "./internal/Rules.ts";
import type * as GitHub from "./Providers.ts";

/**
 * A repository property an organization ruleset matches on.
 */
export interface OrganizationRulesetPropertyCondition {
  /**
   * The name of the repository property.
   */
  name: string;

  /**
   * The property values to match.
   */
  propertyValues: string[];

  /**
   * Whether the property is a custom property or a system property.
   * @default "custom"
   */
  source?: "custom" | "system";
}

export interface OrganizationRulesetProps extends Omit<RulesetRules, "mergeQueue"> {
  /**
   * Organization login.
   */
  organization: string;

  /**
   * Ruleset name. Names are unique per organization and can be updated.
   */
  name: string;

  /**
   * The enforcement level of the ruleset. Can be `disabled`, `active`, or
   * `evaluate` (log-only mode, GitHub Enterprise only).
   * @default "active"
   */
  enforcement?: "disabled" | "active" | "evaluate";

  /**
   * What the ruleset targets: branches, tags, pushes, or the repositories
   * themselves.
   * @default "branch"
   */
  target?: "branch" | "tag" | "push" | "repository";

  /**
   * Which repositories, and which refs in them, the ruleset applies to. Set
   * at most one of `repositoryName`, `repositoryId` and `repositoryProperty`.
   * When none is set, the ruleset applies to every repository.
   */
  conditions?: {
    /**
     * Ref patterns to target. Applies to `branch` and `tag` rulesets, which
     * target every ref (`~ALL`) when it is omitted.
     */
    refName?: {
      /**
       * Ref patterns to include (e.g. `["~DEFAULT_BRANCH", "refs/heads/release/*"]`).
       * @default ["~ALL"]
       */
      include?: string[];

      /**
       * Ref patterns to exclude.
       * @default []
       */
      exclude?: string[];
    };

    /**
     * Target repositories by name.
     */
    repositoryName?: {
      /**
       * Repository name patterns to include. `~ALL` includes every repository.
       * @default ["~ALL"]
       */
      include?: string[];

      /**
       * Repository name patterns to exclude.
       * @default []
       */
      exclude?: string[];

      /**
       * Prevent renaming the targeted repositories.
       * @default false
       */
      protected?: boolean;
    };

    /**
     * Target repositories by ID.
     */
    repositoryId?: {
      /**
       * The IDs of the repositories the ruleset applies to.
       */
      repositoryIds: number[];
    };

    /**
     * Target repositories by their custom or system properties.
     */
    repositoryProperty?: {
      /**
       * Properties a repository must all match.
       * @default []
       */
      include?: OrganizationRulesetPropertyCondition[];

      /**
       * Properties that exclude a repository when any matches.
       * @default []
       */
      exclude?: OrganizationRulesetPropertyCondition[];
    };
  };

  /**
   * Actors allowed to bypass the ruleset. Omit to allow no bypasses.
   */
  bypassActors?: RulesetBypassActor[];

  /**
   * Override the GitHub host or API base URL for this resource only (e.g.
   * `github.example.com` for GitHub Enterprise). Falls back to
   * `GitHub.providers({ baseUrl })`, then to the host resolved by the auth
   * provider. Changing it replaces the resource.
   */
  baseUrl?: string;
}

export interface OrganizationRuleset extends Resource<
  "GitHub.OrganizationRuleset",
  OrganizationRulesetProps,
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
  OrganizationRulesetLookup
> {}

/**
 * Props for {@link OrganizationRuleset.lookup}: find an organization
 * ruleset this stack doesn't manage by its organization and id.
 */
export interface OrganizationRulesetLookup {
  /** Organization login. */
  organization: string;
  /** Ruleset id. */
  rulesetId: number;
  /**
   * GitHub Enterprise Server URL.
   * @default `https://github.com`
   */
  baseUrl?: string;
}

/**
 * A GitHub organization ruleset.
 *
 * `OrganizationRuleset` applies the same rules as {@link Ruleset} to many
 * repositories of an organization at once, chosen by repository name, ID,
 * or property. Every rule of a repository ruleset is available except the
 * merge queue, which GitHub only allows on repository rulesets.
 *
 * Organization rulesets need a GitHub Team or Enterprise plan; on GitHub
 * Free every request fails with `OrgRulesetsRequireTeamPlan`. The token
 * needs the `admin:org` scope, or organization Administration write
 * permission for a fine-grained token.
 *
 * Organization rulesets default to **retain** on removal — destroying the
 * stack does NOT delete the ruleset on GitHub, so a stack teardown never
 * unprotects every repository at once. Opt in to deletion by wrapping the
 * resource in {@link destroy}() from `alchemy/RemovalPolicy`.
 *
 * ### Creating an Organization Ruleset
 * **Example:** Protect Every Default Branch
 * ```typescript
 * yield* GitHub.OrganizationRuleset("default-branches", {
 *   organization: "my-org",
 *   name: "default branch protection",
 *   conditions: {
 *     refName: { include: ["~DEFAULT_BRANCH"] },
 *     repositoryName: { include: ["~ALL"], exclude: ["sandbox-*"] },
 *   },
 *   deletion: true,
 *   nonFastForward: true,
 *   pullRequest: { requiredApprovingReviewCount: 1 },
 * })
 * ```
 *
 * **Example:** Target Repositories by Property
 * ```typescript
 * yield* GitHub.OrganizationRuleset("production-repos", {
 *   organization: "my-org",
 *   name: "production",
 *   conditions: {
 *     refName: { include: ["~DEFAULT_BRANCH"] },
 *     repositoryProperty: {
 *       include: [{ name: "environment", propertyValues: ["production"] }],
 *     },
 *   },
 *   requiredStatusChecks: { checks: [{ context: "ci/test" }] },
 * })
 * ```
 *
 * ### Copilot Code Review
 * **Example:** Request a Copilot Review on Every Repository
 * ```typescript
 * yield* GitHub.OrganizationRuleset("copilot-review", {
 *   organization: "my-org",
 *   name: "Copilot review",
 *   conditions: {
 *     refName: { include: ["~DEFAULT_BRANCH"] },
 *   },
 *   copilotCodeReview: { reviewOnPush: true },
 * })
 * ```
 *
 * ### Adopting an Existing Ruleset
 * Ruleset names are unique per organization. A ruleset that already exists
 * with the same name is foreign until you opt in with `adopt(true)` or
 * `--adopt`; adoption then converges it to the declared props in place.
 *
 * **Example:** Take over a ruleset created in the GitHub UI
 * ```typescript
 * import { adopt } from "alchemy/AdoptPolicy";
 *
 * yield* GitHub.OrganizationRuleset("default-branches", {
 *   organization: "my-org",
 *   name: "default branch protection",
 *   deletion: true,
 * }).pipe(adopt(true))
 * ```
 *
 * ### Looking up an existing ruleset
 * **Example:** Reference an existing organization ruleset
 * ```typescript
 * const ruleset = GitHub.OrganizationRuleset.lookup({ organization: "my-org", rulesetId: 1234 });
 * ```
 *
 * @resource
 * @product Organization
 */
export const OrganizationRuleset = Resource<OrganizationRuleset>("GitHub.OrganizationRuleset", {
  defaultRemovalPolicy: "retain",
});

export const OrganizationRulesetProvider = () =>
  Provider.succeed(OrganizationRuleset, {
    stables: ["rulesetId", "nodeId"],

    diff: Effect.fn(function* ({ news, olds }) {
      if (!isResolved(news)) return;
      if (olds === undefined) return;
      if (
        news.organization.toLowerCase() !== olds.organization.toLowerCase() ||
        (yield* gitHubBaseUrlChanged(olds, news))
      ) {
        return { action: "replace" };
      }
    }),

    lookup: Effect.fn(
      function* ({ organization, rulesetId, baseUrl }) {
        const observed = yield* getOrgRuleset({ organization, baseUrl }, rulesetId);
        return observed === undefined ? undefined : attrsOf(observed);
      },
      (effect, { baseUrl }) => effect.pipe(withBaseUrl(baseUrl)),
    ),

    reconcile: Effect.fn(
      function* ({ news, output }) {
        let observed =
          output === undefined ? undefined : yield* getOrgRuleset(news, output.rulesetId);

        const target = news.target ?? "branch";
        const desired = {
          name: news.name,
          target,
          enforcement: news.enforcement ?? "active",
          bypass_actors: bypassActorsOf(news.bypassActors),
          conditions: conditionsOf(news, target),
          rules: rulesOf(news).filter(isOrgRule),
        } satisfies Omit<Repos.CreateOrgRulesetRequest, "org">;

        if (observed === undefined) {
          observed = yield* Repos.createOrgRuleset({ org: news.organization, ...desired });
        }

        if (rulesetDrifted(observed, desired)) {
          const rulesetId = observed.id;
          observed = yield* Repos.updateOrgRuleset({
            org: news.organization,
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
          const observed = yield* getOrgRuleset(olds, output.rulesetId);
          return observed === undefined ? undefined : attrsOf(observed);
        }
        const rulesets = yield* Stream.runCollect(
          Repos.getOrgRulesets.items({ org: olds.organization, per_page: 100 }),
        ).pipe(Effect.catchTag("NotFound", () => Effect.succeed([])));
        const match = rulesets.find((ruleset) => ruleset.name === olds.name);
        if (match === undefined) return undefined;
        const observed = yield* getOrgRuleset(olds, match.id);
        return observed === undefined ? undefined : Unowned(attrsOf(observed));
      },
      (effect, { olds }) => effect.pipe(withBaseUrl(olds.baseUrl)),
    ),

    delete: Effect.fn(
      function* ({ olds, output }) {
        if (output?.rulesetId === undefined) return;
        yield* Repos.deleteOrgRuleset({
          org: olds.organization,
          ruleset_id: output.rulesetId,
        }).pipe(Effect.catchTag("NotFound", () => Effect.void));
      },
      (effect, { olds }) => effect.pipe(withBaseUrl(olds.baseUrl)),
    ),
  });

const getOrgRuleset = Effect.fn(
  function* (props: Pick<OrganizationRulesetProps, "organization" | "baseUrl">, rulesetId: number) {
    return yield* Repos.getOrgRuleset({
      org: props.organization,
      ruleset_id: rulesetId,
    }).pipe(Effect.catchTag("NotFound", () => Effect.undefined));
  },
  (effect, props) => effect.pipe(withBaseUrl(props.baseUrl)),
);

/**
 * The API conditions for `props`, with GitHub's defaults filled in so they
 * compare equal to what GitHub returns. Branch and tag rulesets always carry
 * a ref condition; push and repository rulesets only when one is set.
 */
const conditionsOf = (
  props: OrganizationRulesetProps,
  target: NonNullable<OrganizationRulesetProps["target"]>,
): Repos.OrgRulesetConditions => {
  const conditions = props.conditions;
  const refName =
    conditions?.refName !== undefined || target === "branch" || target === "tag"
      ? {
          ref_name: {
            include: conditions?.refName?.include ?? ["~ALL"],
            exclude: conditions?.refName?.exclude ?? [],
          },
        }
      : {};
  const property = (spec: OrganizationRulesetPropertyCondition) => ({
    name: spec.name,
    property_values: spec.propertyValues,
    source: spec.source ?? "custom",
  });
  if (conditions?.repositoryId !== undefined) {
    return {
      ...refName,
      repository_id: { repository_ids: conditions.repositoryId.repositoryIds },
    };
  }
  if (conditions?.repositoryProperty !== undefined) {
    return {
      ...refName,
      repository_property: {
        include: (conditions.repositoryProperty.include ?? []).map(property),
        exclude: (conditions.repositoryProperty.exclude ?? []).map(property),
      },
    };
  }
  return {
    ...refName,
    repository_name: {
      include: conditions?.repositoryName?.include ?? ["~ALL"],
      exclude: conditions?.repositoryName?.exclude ?? [],
      protected: conditions?.repositoryName?.protected ?? false,
    },
  };
};
