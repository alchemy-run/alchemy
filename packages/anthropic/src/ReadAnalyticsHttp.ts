import * as organizations from "@distilled.cloud/anthropic/unstable/beta_organizations";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { bindAnthropicAdmin } from "./AnthropicBindings.ts";
import { ReadAnalytics, type AnalyticsClient } from "./ReadAnalytics.ts";

/**
 * HTTP implementation of {@link ReadAnalytics}. Works on any host.
 *
 * ### Provide the layer
 * **Example:** On a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const analytics = yield* Anthropic.ReadAnalytics();
 *   // ...
 * }).pipe(Effect.provide(Anthropic.ReadAnalyticsHttp))
 * ```
 *
 * @layer
 * @product Organization
 * @provides Anthropic.ReadAnalytics
 */
export const ReadAnalyticsHttp = Layer.succeed(
  ReadAnalytics,
  Effect.fn("Anthropic.ReadAnalytics")(function* () {
    const auth = yield* bindAnthropicAdmin;
    const client: AnalyticsClient = {
      summaries: (options) =>
        auth.authorizeStream(organizations.getAnalyticsSummaries.items(options)),
      users: (options) =>
        auth.authorizeStream(organizations.getAnalyticsUsers.items(options ?? {})),
      chatProjects: (options) =>
        auth.authorizeStream(organizations.getAnalyticsChatProjects.items(options ?? {})),
      sessionProjects: (options) =>
        auth.authorizeStream(organizations.getSessionProjects.items(options ?? {})),
      connectors: (options) =>
        auth.authorizeStream(organizations.getAnalyticsConnectors.items(options ?? {})),
      plugins: (options) =>
        auth.authorizeStream(organizations.getAnalyticsPlugins.items(options ?? {})),
      skills: (options) =>
        auth.authorizeStream(organizations.getAnalyticsSkills.items(options ?? {})),
      artifacts: (options) =>
        auth.authorizeStream(organizations.getAnalyticsArtifacts.items(options)),
      usageReport: (options) =>
        auth.authorizeStream(organizations.getAnalyticsUsageReport.items(options)),
      costReport: (options) =>
        auth.authorizeStream(organizations.getAnalyticsCostReport.items(options)),
      userUsageReport: (options) =>
        auth.authorizeStream(organizations.getAnalyticsUserUsageReport.items(options)),
      userCostReport: (options) =>
        auth.authorizeStream(organizations.getAnalyticsUserCostReport.items(options)),
    };
    return client;
  }),
);
