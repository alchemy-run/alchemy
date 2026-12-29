import type * as neptunedata from "@distilled.cloud/aws/neptunedata";
import * as Binding from "alchemy/Binding";
import type { Input } from "alchemy/Input";
import type * as Effect from "effect/Effect";
import type { SecurityGroupId } from "../EC2/SecurityGroup.ts";
import type { SubnetId } from "../EC2/Subnet.ts";
import type { DBCluster } from "./DBCluster.ts";

/**
 * An openCypher query for a Neptune cluster: its text, and the parameters it
 * names as `$name`.
 */
export interface ExecuteOpenCypherQueryRequest {
  /** The openCypher query. */
  openCypherQuery: string;
  /** The values of the query's parameters, by name. */
  parameters?: Record<string, unknown>;
}

export interface ExecuteOpenCypherQueryOptions {
  /**
   * Subnets the host Function is attached to so it can reach the cluster's
   * endpoint. Wired through the host's `vpc` binding channel, the same as
   * setting the Function's `vpc` prop.
   */
  subnetIds?: Input<SubnetId[]>;
  /**
   * Security groups for the host Function's VPC attachment. The cluster's
   * security group must admit them on its port.
   */
  securityGroupIds?: Input<SecurityGroupId[]>;
}

/**
 * Runtime binding that runs openCypher queries on a Neptune {@link DBCluster}
 * over its HTTPS endpoint, signed as the host's IAM identity.
 *
 * At deploy time it grants the host the cluster's query actions
 * (`neptune-db:ReadDataViaQuery`, `WriteDataViaQuery`, `DeleteDataViaQuery`).
 * A cluster with IAM database authentication off takes the same requests and
 * ignores their signature.
 *
 * A Neptune cluster is reached only from inside its VPC: pass `subnetIds`
 * and `securityGroupIds` to attach the Function to the cluster's subnets
 * with a security group the cluster admits on its port. Provide the implementation with
 * `Effect.provide(AWS.Neptune.ExecuteOpenCypherQueryHttp)`.
 *
 * ### Querying a Cluster
 * **Example:** Run a query from a Function in the cluster's VPC
 * ```typescript
 * export default GraphFunction.make(
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const query = yield* AWS.Neptune.ExecuteOpenCypherQuery(cluster, {
 *       subnetIds,
 *       securityGroupIds: [functionSecurityGroup.groupId],
 *     });
 *
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const { results } = yield* query({
 *           openCypherQuery: "MATCH (n:Account {id: $id}) RETURN n.balance AS balance",
 *           parameters: { id: "a-1" },
 *         });
 *         return yield* HttpServerResponse.json(results);
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(AWS.Neptune.ExecuteOpenCypherQueryHttp)),
 * );
 * ```
 *
 * @binding
 */
export interface ExecuteOpenCypherQuery extends Binding.Service<
  ExecuteOpenCypherQuery,
  "AWS.Neptune.ExecuteOpenCypherQuery",
  (
    cluster: DBCluster,
    options?: ExecuteOpenCypherQueryOptions,
  ) => Effect.Effect<
    (
      request: ExecuteOpenCypherQueryRequest,
    ) => Effect.Effect<
      neptunedata.ExecuteOpenCypherQueryOutput,
      neptunedata.ExecuteOpenCypherQueryError
    >
  >
> {}

export const ExecuteOpenCypherQuery = Binding.Service<ExecuteOpenCypherQuery>(
  "AWS.Neptune.ExecuteOpenCypherQuery",
);
