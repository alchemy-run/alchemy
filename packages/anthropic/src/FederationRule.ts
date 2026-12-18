import * as organizations from "@distilled.cloud/anthropic/organizations";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { asOAuth } from "./Credentials.ts";
import { isGeneratedName, jsonEqual, physicalName } from "./internal/Ownership.ts";
import type { Providers } from "./Providers.ts";

/** Which of an issuer's tokens a rule accepts. Every field given must match. */
export interface FederationRuleMatch {
  /** The token's `aud` claim, exactly. */
  audience?: string;
  /**
   * The token's `sub` claim. It must be exactly this value, unless the value
   * ends with `*`: `repo:acme/agents:*` then accepts every subject that
   * starts with `repo:acme/agents:`, so every workflow of one repository.
   */
  subjectPrefix?: string;
  /** Claims the token must carry, each with exactly this value. */
  claims?: Record<string, string>;
  /** A CEL expression over the token's claims, for what the others cannot say. */
  condition?: string;
}

export interface FederationRuleProps {
  /**
   * The rule's name, unique in the organization. If omitted, a unique name
   * is generated from the stack, stage and logical ID. Renaming updates the
   * rule in place.
   */
  name?: string;
  /** What the rule is for. */
  description?: string;
  /** The id of the {@link FederationIssuer} whose tokens this rule accepts. */
  issuer: string;
  /**
   * Which of the issuer's tokens the rule accepts. Match one workload: a
   * subject or a repository, never the issuer alone.
   */
  match: FederationRuleMatch;
  /** The id of the {@link ServiceAccount} a matching token may act as. */
  serviceAccount: string;
  /**
   * The OAuth scope of the tokens issued, space-separated
   * (`workspace:developer`).
   */
  oauthScope: string;
  /**
   * The workspaces the issued tokens may work in: ids, or `"all"` for every
   * workspace the service account can reach.
   */
  workspaces: string[] | "all";
  /**
   * How long an issued token lasts, in seconds.
   * @default the API's default
   */
  tokenLifetimeSeconds?: number;
}

export interface FederationRuleAttributes {
  /** The rule's id (`fdrl_…`). Workloads pass it when they exchange a token. */
  federationRuleId: string;
  /** The rule's name. */
  name: string;
  /** The issuer's id. */
  issuerId: string;
  /** The service account's id. */
  serviceAccountId: string;
  /** The workspaces the issued tokens may work in; empty when it is all of them. */
  workspaceIds: string[];
  /** When the rule was created, RFC 3339. */
  createdAt: string;
}

/** Props for {@link FederationRule.lookup}: find a rule this stack doesn't manage. */
export interface FederationRuleLookup {
  /** The rule's id (`fdrl_…`). */
  federationRuleId: string;
}

export interface FederationRule extends Resource<
  "Anthropic.FederationRule",
  FederationRuleProps,
  FederationRuleAttributes,
  never,
  Providers,
  FederationRuleLookup
> {}

/**
 * A federation rule: which of a {@link FederationIssuer}'s tokens may act
 * as which {@link ServiceAccount}, in which workspaces. A workload presents
 * the token its platform signs and the rule's id, and gets back a
 * short-lived Claude API token. No key is stored anywhere.
 *
 * Scope every rule to one workload. Match the token's subject, repository
 * or role, never the issuer alone: a rule that matches every token of
 * `token.actions.githubusercontent.com` trusts every repository on GitHub.
 *
 * Managing rules takes an OAuth access token with the `org:admin` scope
 * (`authToken` in the Anthropic profile, or `ANTHROPIC_AUTH_TOKEN`).
 * Destroying the resource archives the rule: the API has no delete.
 * @see https://platform.claude.com/docs/en/manage-claude/workload-identity-federation
 *
 * ### Letting a workload act as a service account
 * **Example:** One repository's main branch, in one workspace
 * ```typescript
 * const github = yield* Anthropic.FederationIssuer("GitHub", {
 *   issuerUrl: "https://token.actions.githubusercontent.com",
 * });
 * const deployer = yield* Anthropic.ServiceAccount("Deployer", {});
 * const rule = yield* Anthropic.FederationRule("DeployFromMain", {
 *   issuer: github.federationIssuerId,
 *   serviceAccount: deployer.serviceAccountId,
 *   match: {
 *     audience: "https://api.anthropic.com",
 *     claims: { repository: "acme/agents", ref: "refs/heads/main" },
 *   },
 *   oauthScope: "workspace:developer",
 *   workspaces: [production.workspaceId],
 * });
 * ```
 *
 * **Example:** A condition over the token's claims
 * ```typescript
 * yield* Anthropic.FederationRule("DeployFromTags", {
 *   issuer: github.federationIssuerId,
 *   serviceAccount: deployer.serviceAccountId,
 *   match: {
 *     subjectPrefix: "repo:acme/agents:*",
 *     condition: "claims.ref.startsWith('refs/tags/v')",
 *   },
 *   oauthScope: "workspace:developer",
 *   workspaces: "all",
 * });
 * ```
 *
 * @resource
 * @product Workload Identity
 */
export const FederationRule = Resource<FederationRule>("Anthropic.FederationRule");

const toAttributes = (rule: organizations.FederationRule): FederationRuleAttributes => ({
  federationRuleId: rule.id,
  name: rule.name,
  issuerId: rule.issuer_id,
  serviceAccountId: rule.target.service_account_id,
  workspaceIds: [...rule.workspace_ids],
  createdAt: rule.created_at,
});

const toWireMatch = (match: FederationRuleMatch): organizations.RuleMatch => ({
  audience: match.audience,
  subject_prefix: match.subjectPrefix,
  claims: match.claims,
  condition: match.condition,
});

/** An active rule by id; `undefined` when it is missing or archived. */
const observeRule = (federationRuleId: string) =>
  organizations.getFederationRule({ federation_rule_id: federationRuleId }).pipe(
    Effect.map((rule): organizations.FederationRule | undefined =>
      rule.archived_at === null ? rule : undefined,
    ),
    Effect.catchTag("NotFound", () => Effect.undefined),
    asOAuth,
  );

const findByName = (name: string) =>
  organizations.listFederationRules.items({}).pipe(
    Stream.filter((rule) => rule.name === name && rule.archived_at === null),
    Stream.runHead,
    Effect.map(Option.getOrUndefined),
    asOAuth,
  );

export const FederationRuleProvider = () =>
  Provider.effect(
    FederationRule,
    Effect.gen(function* () {
      return {
        stables: ["federationRuleId", "createdAt"],
        diff: Effect.fn(function* ({ news, output }) {
          if (output === undefined || !isResolved(news)) return undefined;
          // A rule cannot be moved to another issuer. The old rule is
          // archived first, so the new one is not found by the same name.
          if (news.issuer !== output.issuerId) {
            return { action: "replace", deleteFirst: true } as const;
          }
        }),
        lookup: Effect.fn(function* ({ federationRuleId }) {
          const rule = yield* observeRule(federationRuleId);
          return rule === undefined ? undefined : toAttributes(rule);
        }),
        read: Effect.fn(function* ({ id, olds, output }) {
          const name = yield* physicalName(id, olds?.name);
          const rule =
            output !== undefined
              ? yield* observeRule(output.federationRuleId)
              : yield* findByName(name);
          if (rule === undefined) return undefined;
          const attrs = toAttributes(rule);
          // A rule has no metadata to stamp: one this stack has no record
          // of creating is somebody else's until adopted.
          return output !== undefined ? attrs : Unowned(attrs);
        }),
        reconcile: Effect.fn(function* ({ id, news, output, session }) {
          const name = yield* physicalName(id, news.name);
          const all = news.workspaces === "all";
          const workspaces = news.workspaces === "all" ? [] : [...news.workspaces];
          const match = toWireMatch(news.match);
          const target = { type: "service_account", service_account_id: news.serviceAccount };

          // Observe — the id in state, else the active rule of this name.
          let rule =
            output !== undefined
              ? yield* observeRule(output.federationRuleId)
              : yield* findByName(name);

          // Ensure — a new rule starts with its first workspace.
          if (rule === undefined) {
            yield* session.note(`Creating federation rule ${name}...`);
            rule = yield* organizations
              .createFederationRule({
                name,
                description: news.description,
                issuer_id: news.issuer,
                match,
                target,
                oauth_scope: news.oauthScope,
                token_lifetime_seconds: news.tokenLifetimeSeconds,
                applies_to_all_workspaces: all,
                workspace_id: all ? undefined : workspaces[0],
              })
              .pipe(asOAuth);
          }

          // Sync — workspaces to add go first: a rule that stops applying to
          // every workspace must already name one.
          const observed = new Set(rule.workspace_ids);
          const desired = new Set(workspaces);
          const ruleId = rule.id;
          const observedIds = [...observed];
          yield* Effect.forEach(
            workspaces.filter((workspace) => !observed.has(workspace)),
            (workspace_id) =>
              organizations
                .addFederationRuleWorkspace({ federation_rule_id: ruleId, workspace_id })
                .pipe(asOAuth),
          );
          // Sync — the rule's own settings, against what the API reports.
          if (
            rule.name !== name ||
            (rule.description ?? undefined) !== news.description ||
            !jsonEqual(rule.match, match) ||
            rule.target.service_account_id !== news.serviceAccount ||
            rule.oauth_scope !== news.oauthScope ||
            rule.applies_to_all_workspaces !== all ||
            (news.tokenLifetimeSeconds !== undefined &&
              rule.token_lifetime_seconds !== news.tokenLifetimeSeconds)
          ) {
            rule = yield* organizations
              .updateFederationRule({
                federation_rule_id: rule.id,
                name,
                description: news.description ?? null,
                match,
                target,
                oauth_scope: news.oauthScope,
                token_lifetime_seconds: news.tokenLifetimeSeconds,
                applies_to_all_workspaces: all,
              })
              .pipe(asOAuth);
          }

          // Sync — workspaces to remove, last.
          yield* Effect.forEach(
            observedIds.filter((workspace) => !desired.has(workspace)),
            (workspace_id) =>
              organizations
                .removeFederationRuleWorkspace({ federation_rule_id: ruleId, workspace_id })
                .pipe(
                  Effect.catchTag("NotFound", () => Effect.void),
                  asOAuth,
                ),
          );
          const settled = yield* observeRule(ruleId);
          return toAttributes(settled ?? rule);
        }),
        // The API has no delete: archiving is as far as a rule goes.
        delete: Effect.fn(function* ({ output }) {
          const rule = yield* observeRule(output.federationRuleId);
          if (rule === undefined) return;
          yield* organizations
            .archiveFederationRule({ federation_rule_id: output.federationRuleId })
            .pipe(
              Effect.catchTag("NotFound", () => Effect.void),
              asOAuth,
            );
        }),
        list: Effect.fn(function* () {
          const all = yield* Stream.runCollect(organizations.listFederationRules.items({})).pipe(
            asOAuth,
          );
          return Array.from(all)
            .filter((rule) => rule.archived_at === null && isGeneratedName(rule.name))
            .map(toAttributes);
        }),
      };
    }),
  );
