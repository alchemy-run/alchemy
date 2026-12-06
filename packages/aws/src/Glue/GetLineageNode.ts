import type * as glue from "@distilled.cloud/aws/glue";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";

/**
 * Request for {@link GetLineageNode}.
 */
export interface GetLineageNodeRequest extends glue.GetLineageNodeRequest {}

/**
 * Runtime binding for `glue:GetLineageNode`.
 *
 * Reads one node of the Glue Data Catalog lineage graph, a dataset or a job,
 * with the ids of the nodes immediately upstream and downstream of it.
 * `Identifier` is either a node id or a source identifier. For a node built
 * from an OpenLineage event, the source identifier is `{namespace}.{name}`
 * for a job and `{namespace}/{name}` for a dataset. A dataset whose
 * namespace is an ARN prefix joins with `:` instead, which makes it the ARN
 * of the Data Catalog table. Provide the implementation with
 * `Effect.provide(AWS.Glue.GetLineageNodeHttp)`.
 *
 * ### Data Lineage
 * **Example:** Find What Feeds a Dataset
 * ```typescript
 * // init: an account-level binding takes no resource
 * const getLineageNode = yield* AWS.Glue.GetLineageNode();
 *
 * // runtime
 * const dataset = yield* getLineageNode({ Identifier: "orders/daily_totals" });
 * const upstream = yield* Effect.forEach(dataset.UpstreamNodes ?? [], (node) =>
 *   getLineageNode({ Identifier: node.Id! }),
 * );
 * ```
 *
 * @binding
 */
export interface GetLineageNode extends Binding.Service<
  GetLineageNode,
  "AWS.Glue.GetLineageNode",
  () => Effect.Effect<
    (
      request: GetLineageNodeRequest,
    ) => Effect.Effect<glue.GetLineageNodeResponse, glue.GetLineageNodeError>
  >
> {}

export const GetLineageNode = Binding.Service<GetLineageNode>("AWS.Glue.GetLineageNode");
