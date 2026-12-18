import * as organizations from "@distilled.cloud/anthropic/unstable/beta_organizations";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { bindAnthropicAdmin } from "./AnthropicBindings.ts";
import { ReadUsage, type UsageClient } from "./ReadUsage.ts";

/** The cross-product usage and cost analytics name this beta. */
const ANALYTICS_BETA = ["analytics-usage-cost-2026-08-24"];

/**
 * HTTP implementation of {@link ReadUsage}. Works on any host.
 *
 * ### Provide the layer
 * **Example:** On a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const usage = yield* Anthropic.ReadUsage();
 *   // ...
 * }).pipe(Effect.provide(Anthropic.ReadUsageHttp))
 * ```
 *
 * @layer
 * @product Organization
 * @provides Anthropic.ReadUsage
 */
export const ReadUsageHttp = Layer.succeed(
  ReadUsage,
  Effect.fn("Anthropic.ReadUsage")(function* () {
    const auth = yield* bindAnthropicAdmin;
    const client: UsageClient = {
      messages: (options) =>
        auth.authorizeStream(organizations.getMessagesUsageReport.items(options)),
      cost: (options) => auth.authorizeStream(organizations.getCostReport.items(options)),
      analyticsUsage: (options) =>
        auth.authorizeStream(
          organizations.getAnalyticsUsage.items({ ...options, anthropicBeta: ANALYTICS_BETA }),
        ),
      analyticsCost: (options) =>
        auth.authorizeStream(
          organizations.getAnalyticsCost.items({ ...options, anthropicBeta: ANALYTICS_BETA }),
        ),
      claudeCode: (day) =>
        auth.authorizeStream(organizations.getClaudeCodeUsageReport.items({ starting_at: day })),
    };
    return client;
  }),
);
