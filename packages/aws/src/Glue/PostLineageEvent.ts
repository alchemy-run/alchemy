import type * as glue from "@distilled.cloud/aws/glue";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";

/**
 * Request for {@link PostLineageEvent}.
 */
export interface PostLineageEventRequest extends glue.PostLineageEventRequest {}

/**
 * Runtime binding for `glue:PostLineageEvent`.
 *
 * Publishes an OpenLineage run or dataset event to the Glue Data Catalog.
 * The event names a run and the datasets it read and wrote, and Glue builds
 * the lineage graph from it. Glue processes the event in the background, so
 * a node it describes takes around half a minute to become readable with
 * `GetLineageNode`. Provide the implementation with
 * `Effect.provide(AWS.Glue.PostLineageEventHttp)`.
 *
 * ### Data Lineage
 * **Example:** Record What a Run Read and Wrote
 * ```typescript
 * // init: an account-level binding takes no resource
 * const postLineageEvent = yield* AWS.Glue.PostLineageEvent();
 *
 * // runtime
 * yield* postLineageEvent({
 *   Event: JSON.stringify({
 *     eventType: "COMPLETE",
 *     eventTime: new Date().toISOString(),
 *     run: { runId },
 *     job: { namespace: "orders", name: "nightly-rollup" },
 *     inputs: [{ namespace: "orders", name: "raw_orders" }],
 *     outputs: [{ namespace: "orders", name: "daily_totals" }],
 *     producer: "https://example.com/rollup",
 *     schemaURL: "https://openlineage.io/spec/2-0-2/OpenLineage.json#/$defs/RunEvent",
 *   }),
 * });
 * ```
 *
 * @binding
 */
export interface PostLineageEvent extends Binding.Service<
  PostLineageEvent,
  "AWS.Glue.PostLineageEvent",
  () => Effect.Effect<
    (
      request: PostLineageEventRequest,
    ) => Effect.Effect<glue.PostLineageEventResponse, glue.PostLineageEventError>
  >
> {}

export const PostLineageEvent = Binding.Service<PostLineageEvent>("AWS.Glue.PostLineageEvent");
