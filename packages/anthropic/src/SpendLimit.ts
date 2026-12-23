import * as organizations from "@distilled.cloud/anthropic/unstable/beta_organizations";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { asAdmin } from "./Credentials.ts";
import { jsonEqual } from "./internal/Ownership.ts";
import type { Providers } from "./Providers.ts";

/** Reading spend limits names this beta. */
const SPEND_LIMITS_BETA = ["spend-limit-reads-2026-09-26"];

/** Who a spend limit holds: the whole organization, one workspace, or one person. */
export type SpendLimitScope =
  | { type: "organization" }
  | {
      type: "workspace";
      /** The workspace's id (`wrkspc_…`). */
      workspaceId: string;
    }
  | {
      type: "user";
      /** The member's id (`user_…`). */
      userId: string;
    };

export interface SpendLimitProps {
  /** Who the limit holds. Changing it replaces the limit. */
  scope: SpendLimitScope;
  /**
   * The most that may be spent in each period, in the organization's
   * currency, as a decimal string (`"500.00"`).
   */
  amount: string;
  /**
   * How often the spend counted against the limit starts again. Changing it
   * replaces the limit.
   * @default "monthly"
   */
  period?: "daily" | "weekly" | "monthly";
}

export interface SpendLimitAttributes {
  /** The limit's id. */
  spendLimitId: string;
  /** Who the limit holds. */
  scope: SpendLimitScope;
  /** The most that may be spent in each period. */
  amount: string;
  /** The currency of `amount`. */
  currency: string;
  /** How often the counted spend starts again. */
  period: string;
}

export interface SpendLimit extends Resource<
  "Anthropic.SpendLimit",
  SpendLimitProps,
  SpendLimitAttributes,
  never,
  Providers
> {}

/**
 * A spend limit: the most your organization, one workspace or one member
 * may spend in a day, a week or a month. Use it to cap a staging workspace,
 * or to keep one person's usage from running away.
 *
 * Spend limits exist for organizations on a seat-based plan. An
 * organization billed for API usage alone is refused with
 * `OrganizationTypeNotSupported`.
 *
 * Managing limits takes the organization's Admin API key (`adminApiKey` in
 * the Anthropic profile, or `ANTHROPIC_ADMIN_API_KEY`). Destroying the
 * resource removes the limit.
 * @see https://platform.claude.com/docs/en/manage-claude/admin-api
 *
 * ### Capping a workspace
 * **Example:** $500 a month for staging
 * ```typescript
 * const staging = yield* Anthropic.Workspace("Staging", {});
 * yield* Anthropic.SpendLimit("StagingBudget", {
 *   scope: { type: "workspace", workspaceId: staging.workspaceId },
 *   amount: "500.00",
 * });
 * ```
 *
 * ### Capping one member
 * **Example:** $20 a day for one person
 * ```typescript
 * yield* Anthropic.SpendLimit("AliceDaily", {
 *   scope: { type: "user", userId: "user_01WCz1FkmYMm4gnmykNKUu3Q" },
 *   amount: "20.00",
 *   period: "daily",
 * });
 * ```
 *
 * @resource
 * @product Organization
 */
export const SpendLimit = Resource<SpendLimit>("Anthropic.SpendLimit");

const toWireScope = (scope: SpendLimitScope) =>
  scope.type === "workspace"
    ? { type: "workspace", workspace_id: scope.workspaceId }
    : scope.type === "user"
      ? { type: "user", user_id: scope.userId }
      : { type: "organization" };

const fromWireScope = (
  scope: organizations.BetaSpendLimitScope,
  fallback: SpendLimitScope,
): SpendLimitScope =>
  "workspace_id" in scope
    ? { type: "workspace", workspaceId: scope.workspace_id }
    : "user_id" in scope
      ? { type: "user", userId: scope.user_id }
      : scope.type === "organization"
        ? { type: "organization" }
        : fallback;

const toAttributes = (
  limit: organizations.BetaSpendLimit,
  scope: SpendLimitScope,
): SpendLimitAttributes => ({
  spendLimitId: limit.id,
  scope: fromWireScope(limit.scope, scope),
  amount: limit.amount ?? "",
  currency: limit.currency,
  period: limit.period,
});

/** A limit that still holds an amount; `undefined` when it is missing or cleared. */
const observeLimit = (spendLimitId: string) =>
  organizations.getSpendLimit({ spend_limit_id: spendLimitId }).pipe(
    Effect.map((limit): organizations.BetaSpendLimit | undefined =>
      limit.amount === null ? undefined : limit,
    ),
    Effect.catchTag("NotFound", () => Effect.undefined),
    asAdmin,
  );

/** The limit already set on this scope and period, if any: a scope has one per period. */
const findByScope = (scope: SpendLimitScope, period: string) =>
  organizations.listSpendLimits.items({ anthropicBeta: SPEND_LIMITS_BETA }).pipe(
    Stream.filter(
      (limit) =>
        limit.amount !== null &&
        limit.period === period &&
        jsonEqual(fromWireScope(limit.scope, { type: "organization" }), scope) &&
        limit.scope.type === scope.type,
    ),
    Stream.runHead,
    Effect.map(Option.getOrUndefined),
    asAdmin,
  );

export const SpendLimitProvider = () =>
  Provider.effect(
    SpendLimit,
    Effect.gen(function* () {
      return {
        stables: ["spendLimitId", "scope", "period", "currency"],
        diff: Effect.fn(function* ({ news, output }) {
          if (output === undefined || !isResolved(news)) return undefined;
          if (
            !jsonEqual(news.scope, output.scope) ||
            (news.period ?? "monthly") !== output.period
          ) {
            return { action: "replace" } as const;
          }
        }),
        read: Effect.fn(function* ({ olds, output }) {
          if (output === undefined) {
            if (olds === undefined) return undefined;
            const found = yield* findByScope(olds.scope, olds.period ?? "monthly");
            // A limit this stack has no record of setting is somebody else's.
            return found === undefined ? undefined : Unowned(toAttributes(found, olds.scope));
          }
          const limit = yield* observeLimit(output.spendLimitId);
          return limit === undefined ? undefined : toAttributes(limit, output.scope);
        }),
        reconcile: Effect.fn(function* ({ news, output, session }) {
          const period = news.period ?? "monthly";

          // Observe — the id in state, else the limit already on this scope.
          const observed =
            output !== undefined
              ? yield* observeLimit(output.spendLimitId)
              : yield* findByScope(news.scope, period);

          // Sync — setting a limit creates it or replaces its amount.
          if (observed !== undefined && observed.amount === news.amount) {
            return toAttributes(observed, news.scope);
          }
          yield* session.note(`Setting a ${period} spend limit of ${news.amount}...`);
          const limit = yield* organizations
            .setSpendLimit({ scope: toWireScope(news.scope), amount: news.amount, period })
            .pipe(asAdmin);
          return toAttributes(limit, news.scope);
        }),
        delete: Effect.fn(function* ({ output }) {
          yield* organizations.deleteSpendLimit({ spend_limit_id: output.spendLimitId }).pipe(
            Effect.catchTag("NotFound", () => Effect.void),
            asAdmin,
          );
        }),
        // A limit carries no marker of who set it, so nothing is listed.
        list: Effect.fn(function* () {
          return yield* Stream.runCollect(Stream.empty).pipe(
            Effect.map((none): SpendLimitAttributes[] => Array.from(none)),
          );
        }),
      };
    }),
  );
