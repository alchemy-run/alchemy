import type * as acm from "@distilled.cloud/aws/acm";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";

export interface GetInventoryInsightsRequest extends acm.GetInventoryInsightsInput {}

/**
 * Runtime binding for `acm:GetInventoryInsights`.
 *
 * An account-level operation (no certificate argument) that returns
 * certificate counts from ACM's certificate inventory for organizations,
 * grouped by the aggregates you request: `Region`, `KeyAlgorithm`,
 * `IssuanceType`, `InUse`, `ExpiryWindow` or `HighestFindingSeverity`. Each
 * entry in `RequestedAggregates` selects exactly one aggregate, and an
 * aggregate may appear only once.
 *
 * The caller must be the organization's management account or its delegated
 * administrator. The counts are precomputed: each result carries its own
 * `UpdatedAt` and is computed on its own, so one aggregate can be `FAILED`
 * while the others are `COMPLETE`. Until the organization turns the inventory
 * on (an ACM Essentials or Pro plan), `CertificateCount` is `0` and ranked
 * aggregates are `COMPLETE` with no groups.
 *
 * Calls go to `us-east-1`, like the other ACM bindings. Provide the
 * implementation with `Effect.provide(AWS.ACM.GetInventoryInsightsHttp)`.
 * ### Inspecting the Certificate Inventory
 * **Example:** Count Certificates by Region and Key Algorithm
 * ```typescript
 * // init — account-level binding takes no resource
 * const getInventoryInsights = yield* AWS.ACM.GetInventoryInsights();
 *
 * // runtime
 * const insights = yield* getInventoryInsights({
 *   RequestedAggregates: [{ Region: {} }, { KeyAlgorithm: {} }],
 * });
 * for (const aggregate of insights.Aggregates) {
 *   for (const group of aggregate.Groups ?? []) {
 *     yield* Effect.log(`${aggregate.Aggregate} ${group.Value}: ${group.Count}`);
 *   }
 * }
 * ```
 *
 * @binding
 */
export interface GetInventoryInsights extends Binding.Service<
  GetInventoryInsights,
  "AWS.ACM.GetInventoryInsights",
  () => Effect.Effect<
    (
      request: GetInventoryInsightsRequest,
    ) => Effect.Effect<acm.GetInventoryInsightsOutput, acm.GetInventoryInsightsError>
  >
> {}

export const GetInventoryInsights = Binding.Service<GetInventoryInsights>(
  "AWS.ACM.GetInventoryInsights",
);
