import * as Endpoint from "@distilled.cloud/aws/Endpoint";
import * as neptunedata from "@distilled.cloud/aws/neptunedata";
import * as Output from "alchemy/Output";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as AWSBindings from "../AWSBindings.ts";
import type { DBCluster } from "./DBCluster.ts";
import {
  ExecuteOpenCypherQuery,
  type ExecuteOpenCypherQueryOptions,
  type ExecuteOpenCypherQueryRequest,
} from "./ExecuteOpenCypherQuery.ts";

/**
 * HTTP implementation of the {@link ExecuteOpenCypherQuery} binding: signs
 * `neptune-db` requests against the cluster's own endpoint and, at deploy
 * time, grants the query actions on the cluster's data to the host.
 */
export const ExecuteOpenCypherQueryHttp = Layer.effect(
  ExecuteOpenCypherQuery,
  Effect.gen(function* () {
    const bind = yield* AWSBindings.Bind;
    const execute = yield* AWSBindings.withCredentials(neptunedata.executeOpenCypherQuery);

    return Effect.fn(function* (cluster: DBCluster, options: ExecuteOpenCypherQueryOptions = {}) {
      const host = yield* cluster.endpoint;
      const port = yield* cluster.port;
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        // arn:aws:rds:<region>:<account>:cluster:<id> names the cluster;
        // its data is arn:aws:neptune-db:<region>:<account>:<resource id>/*.
        const data = Output.map(cluster.dbClusterArn, (arn) => {
          const [, partition, , region, account] = arn.split(":");
          return `arn:${partition}:neptune-db:${region}:${account}`;
        });
        yield* bind`AWS.Neptune.ExecuteOpenCypherQuery(${cluster})`({
          policyStatements: [
            {
              Effect: "Allow",
              Action: [
                "neptune-db:ReadDataViaQuery",
                "neptune-db:WriteDataViaQuery",
                "neptune-db:DeleteDataViaQuery",
              ],
              Resource: [Output.interpolate`${data}:${cluster.dbClusterResourceId}/*`],
            },
          ],
        });
        if (options.subnetIds !== undefined || options.securityGroupIds !== undefined) {
          yield* AWSBindings.bindVpc`AWS.Neptune.ExecuteOpenCypherQuery(${cluster})`({
            subnetIds: options.subnetIds ?? [],
            securityGroupIds: options.securityGroupIds ?? [],
          });
        }
      }
      return Effect.fn(`AWS.Neptune.ExecuteOpenCypherQuery(${cluster.LogicalId})`)(function* (
        request: ExecuteOpenCypherQueryRequest,
      ) {
        const address = `https://${yield* host}:${(yield* port) ?? 8182}`;
        return yield* execute({
          openCypherQuery: request.openCypherQuery,
          parameters:
            request.parameters === undefined ? undefined : JSON.stringify(request.parameters),
        }).pipe(Effect.provide(Endpoint.of(address)));
      });
    });
  }),
);
