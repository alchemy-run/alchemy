import { Network } from "@alchemy.run/aws/EC2/Network";
import { SecurityGroup } from "@alchemy.run/aws/EC2/SecurityGroup";
import * as Lambda from "@alchemy.run/aws/Lambda";
import * as Neptune from "@alchemy.run/aws/Neptune";
import * as OntologyAWS from "@alchemy.run/ontology/AWS";
import * as PropertyGraph from "@alchemy.run/ontology/PropertyGraph";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import path from "pathe";
import { storeCases } from "../storeCases.ts";

export class NeptuneClusterFunction extends Lambda.Function<Lambda.Function>()(
  "NeptuneClusterFunction",
) {}

/**
 * A Lambda in a Neptune cluster's VPC that keeps an ontology's facts in the
 * cluster and runs one store case per request: `GET /case/<n>`.
 */
export default NeptuneClusterFunction.make(
  {
    main: path.resolve(import.meta.dirname, "neptune-cluster-function.ts"),
    functionUrl: true,
    timeout: Duration.seconds(120),
    memorySize: 512,
  },
  Effect.gen(function* () {
    // A network with no way out: the function reaches the cluster and nothing else.
    const network = yield* Network("GraphNet", { cidrBlock: "10.52.0.0/16" });
    const functionSecurityGroup = yield* SecurityGroup("GraphFunctionSecurityGroup", {
      vpcId: network.vpcId,
      description: "The Lambda that asks the ontology's Neptune cluster",
    });
    const clusterSecurityGroup = yield* SecurityGroup("GraphClusterSecurityGroup", {
      vpcId: network.vpcId,
      description: "The ontology's Neptune cluster (openCypher from the Lambda)",
      ingress: [
        {
          ipProtocol: "tcp",
          fromPort: 8182,
          toPort: 8182,
          referencedGroupId: functionSecurityGroup.groupId,
          description: "openCypher from the Lambda",
        },
      ],
    });
    const subnets = yield* Neptune.DBSubnetGroup("GraphSubnets", {
      description: "The ontology's Neptune cluster",
      subnetIds: network.privateSubnetIds,
    });
    const cluster = yield* Neptune.DBCluster("GraphCluster", {
      dbSubnetGroupName: subnets.dbSubnetGroupName,
      vpcSecurityGroupIds: [clusterSecurityGroup.groupId],
      backupRetentionPeriod: "1 day",
      deletionProtection: false,
      enableIAMDatabaseAuthentication: true,
      // The smallest a cluster goes. It bills by the hour while it stands.
      serverlessV2ScalingConfiguration: { minCapacity: 1, maxCapacity: 2.5 },
    });
    yield* Neptune.DBInstance("GraphWriter", {
      dbClusterIdentifier: cluster.dbClusterIdentifier,
      dbInstanceClass: "db.serverless",
    });
    const database = Layer.succeed(
      PropertyGraph.Database,
      yield* PropertyGraph.Database.pipe(
        Effect.provide(
          OntologyAWS.NeptuneCluster(cluster, {
            subnetIds: network.privateSubnetIds,
            securityGroupIds: [functionSecurityGroup.groupId],
          }),
        ),
      ),
    );
    const cases = Object.entries(storeCases);

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const n = /^\/case\/(\d+)$/.exec(new URL(request.originalUrl).pathname)?.[1];
        if (n === undefined) return yield* HttpServerResponse.json({ cases: cases.length });
        const [name, run] = cases[Number(n)]!;
        // Each case starts with no facts.
        yield* Effect.flatMap(PropertyGraph.Database, (graph) =>
          graph.query("MATCH (n) DETACH DELETE n"),
        ).pipe(Effect.provide(database));
        const exit = yield* Effect.exit(
          run((ontology) => PropertyGraph.Store(ontology).pipe(Layer.provide(database))),
        );
        return yield* HttpServerResponse.json({
          name,
          failed: exit._tag === "Failure" ? String(exit.cause).slice(0, 4000) : undefined,
        });
      }).pipe(Effect.orDie),
    };
  }).pipe(Effect.provide(Neptune.ExecuteOpenCypherQueryHttp)),
);
