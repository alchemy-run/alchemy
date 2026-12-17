import type * as organizations from "@distilled.cloud/anthropic/unstable/beta_organizations";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type * as Stream from "effect/Stream";

/** One time bucket of token usage, with a result per group. */
export type MessagesUsageBucket = organizations.BetaMessagesUsageReportTimeBucket;
/** One time bucket of cost, with a result per group. */
export type CostBucket = organizations.BetaCostReportTimeBucket;
/** One person's Claude Code activity on one day. */
export type ClaudeCodeUsage = organizations.BetaClaudeCodeUsageReportItem;

/** Which usage to report, and how to slice it. */
export type MessagesUsageOptions = Omit<
  organizations.GetMessagesUsageReportRequest,
  "limit" | "page" | "anthropicBeta" | "anthropicVersion"
>;

/** Which cost to report, and how to slice it. */
export type CostOptions = Omit<
  organizations.GetCostReportRequest,
  "limit" | "page" | "anthropicBeta" | "anthropicVersion"
>;

/** Read what the organization used and what it cost. */
export interface UsageClient {
  /**
   * Token usage of the Messages API from `starting_at`, in time buckets:
   * filter and group it by workspace, API key, model and more.
   */
  messages(
    options: MessagesUsageOptions,
  ): Stream.Stream<MessagesUsageBucket, organizations.GetMessagesUsageReportError, RuntimeContext>;
  /** Cost in USD from `starting_at`, in daily buckets, grouped by workspace or description. */
  cost(
    options: CostOptions,
  ): Stream.Stream<CostBucket, organizations.GetCostReportError, RuntimeContext>;
  /** Claude Code activity on one day (`YYYY-MM-DD`, UTC), a record per person. */
  claudeCode(
    day: string,
  ): Stream.Stream<ClaudeCodeUsage, organizations.GetClaudeCodeUsageReportError, RuntimeContext>;
}

/**
 * Read your organization's usage and cost from your own code: a daily
 * report per workspace, a budget alert, or a bill split between teams.
 *
 * Reports lag real time by a few minutes, and each call covers a bounded
 * span: the streams read on, page by page, as you pull them.
 *
 * :::caution
 * The host is given the organization's Admin API key, bound into it as a
 * secret. An admin key can change every workspace and member of the
 * organization, and the API has no read-only one: bind this only into a
 * host you trust with that.
 * :::
 *
 * ### Reading usage
 * **Example:** Yesterday's tokens per workspace and model
 * ```typescript
 * const usage = yield* Anthropic.ReadUsage();
 * // in fetch:
 * const buckets = yield* usage
 *   .messages({
 *     starting_at: "2026-01-01T00:00:00Z",
 *     ending_at: "2026-01-02T00:00:00Z",
 *     bucket_width: "1d",
 *     group_by__: ["workspace_id", "model"],
 *   })
 *   .pipe(Stream.runCollect);
 * ```
 *
 * ### Reading cost
 * **Example:** This month's cost per workspace
 * ```typescript
 * const cost = yield* usage
 *   .cost({ starting_at: "2026-01-01T00:00:00Z", group_by__: ["workspace_id"] })
 *   .pipe(Stream.runCollect);
 * ```
 *
 * @binding
 * @product Organization
 */
export interface ReadUsage extends Binding.Service<
  ReadUsage,
  "Anthropic.ReadUsage",
  () => Effect.Effect<UsageClient>
> {}

export const ReadUsage = Binding.Service<ReadUsage>("Anthropic.ReadUsage");
