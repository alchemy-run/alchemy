import type * as organizations from "@distilled.cloud/anthropic/unstable/beta_organizations";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type * as Stream from "effect/Stream";

/** A report's filters: the request without its paging and header members. */
type Filters<Request> = Omit<Request, "limit" | "page" | "anthropicBeta" | "anthropicVersion">;

/** Read how your organization's members use Claude's apps. */
export interface AnalyticsClient {
  /** One day's activity across the organization, a summary per day from `starting_date`. */
  summaries(
    options: Filters<organizations.GetAnalyticsSummariesRequest>,
  ): Stream.Stream<
    organizations.BetaAnalyticsSingleDayActivitySummary,
    organizations.GetAnalyticsSummariesError,
    RuntimeContext
  >;
  /** Each member's activity. */
  users(
    options?: Filters<organizations.GetAnalyticsUsersRequest>,
  ): Stream.Stream<
    organizations.BetaAnalyticsUserActivity,
    organizations.GetAnalyticsUsersError,
    RuntimeContext
  >;
  /** Activity per chat project. */
  chatProjects(
    options?: Filters<organizations.GetAnalyticsChatProjectsRequest>,
  ): Stream.Stream<
    organizations.BetaAnalyticsProjectActivity,
    organizations.GetAnalyticsChatProjectsError,
    RuntimeContext
  >;
  /** Activity per session project. */
  sessionProjects(
    options?: Filters<organizations.GetSessionProjectsRequest>,
  ): Stream.Stream<
    organizations.BetaAnalyticsSessionProjectActivity,
    organizations.GetSessionProjectsError,
    RuntimeContext
  >;
  /** Activity per connector. */
  connectors(
    options?: Filters<organizations.GetAnalyticsConnectorsRequest>,
  ): Stream.Stream<
    organizations.BetaAnalyticsConnectorActivity,
    organizations.GetAnalyticsConnectorsError,
    RuntimeContext
  >;
  /** Activity per plugin. */
  plugins(
    options?: Filters<organizations.GetAnalyticsPluginsRequest>,
  ): Stream.Stream<
    organizations.BetaAnalyticsPluginActivity,
    organizations.GetAnalyticsPluginsError,
    RuntimeContext
  >;
  /** Activity per skill. */
  skills(
    options?: Filters<organizations.GetAnalyticsSkillsRequest>,
  ): Stream.Stream<
    organizations.BetaAnalyticsSkillActivity,
    organizations.GetAnalyticsSkillsError,
    RuntimeContext
  >;
  /** Artifacts made on one day. */
  artifacts(
    options: Filters<organizations.GetAnalyticsArtifactsRequest>,
  ): Stream.Stream<
    organizations.BetaAnalyticsArtifactActivity,
    organizations.GetAnalyticsArtifactsError,
    RuntimeContext
  >;
  /** Usage in time buckets from `starting_at`. */
  usageReport(
    options: Filters<organizations.GetAnalyticsUsageReportRequest>,
  ): Stream.Stream<
    organizations.BetaAnalyticsUsageReportTimeBucket,
    organizations.GetAnalyticsUsageReportError,
    RuntimeContext
  >;
  /** Cost in time buckets from `starting_at`. */
  costReport(
    options: Filters<organizations.GetAnalyticsCostReportRequest>,
  ): Stream.Stream<
    organizations.BetaAnalyticsCostReportTimeBucket,
    organizations.GetAnalyticsCostReportError,
    RuntimeContext
  >;
  /** Usage per member from `starting_at`. */
  userUsageReport(
    options: Filters<organizations.GetAnalyticsUserUsageReportRequest>,
  ): Stream.Stream<
    organizations.BetaAnalyticsUsageUsersItem,
    organizations.GetAnalyticsUserUsageReportError,
    RuntimeContext
  >;
  /** Cost per member from `starting_at`. */
  userCostReport(
    options: Filters<organizations.GetAnalyticsUserCostReportRequest>,
  ): Stream.Stream<
    organizations.BetaAnalyticsCostUsersItem,
    organizations.GetAnalyticsUserCostReportError,
    RuntimeContext
  >;
}

/**
 * Read how your organization's members use Claude's apps from your own
 * code: who is active, which projects, connectors, plugins and skills are
 * used, and what each member's usage costs.
 *
 * For what the API itself used and cost, use {@link ReadUsage}.
 *
 * These reports take an Admin API key with the `read:analytics` scope. A
 * key with `api:admin` alone is refused with `MissingScopes`.
 *
 * :::caution
 * The host is given the organization's Admin API key, bound into it as a
 * secret. Bind this only into a host you trust with that.
 * :::
 *
 * ### Reading activity
 * **Example:** Each member's activity
 * ```typescript
 * export default class Api extends Cloudflare.Worker<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const analytics = yield* Anthropic.ReadAnalytics();
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const users = yield* analytics.users().pipe(Stream.runCollect);
 *         return yield* HttpServerResponse.json(users);
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Anthropic.ReadAnalyticsHttp)),
 * ) {}
 * ```
 *
 * **Example:** What each member's usage cost this month
 * ```typescript
 * const cost = yield* analytics
 *   .userCostReport({ starting_at: "2026-01-01T00:00:00Z" })
 *   .pipe(Stream.runCollect);
 * ```
 *
 * @binding
 * @product Organization
 */
export interface ReadAnalytics extends Binding.Service<
  ReadAnalytics,
  "Anthropic.ReadAnalytics",
  () => Effect.Effect<AnalyticsClient>
> {}

export const ReadAnalytics = Binding.Service<ReadAnalytics>("Anthropic.ReadAnalytics");
