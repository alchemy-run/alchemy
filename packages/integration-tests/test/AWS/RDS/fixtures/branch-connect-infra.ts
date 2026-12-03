import { Network } from "@alchemy.run/aws/EC2/Network";
import { SecurityGroup } from "@alchemy.run/aws/EC2/SecurityGroup";
import * as RDS from "@alchemy.run/aws/RDS";
import * as Effect from "effect/Effect";

/**
 * An Aurora PostgreSQL cluster and a branch of it for the `RDS.Connect`
 * branch fixture, shared by the Lambda fixture and the test's stack program
 * (declarations dedupe by logical ID).
 *
 * Topology: an isolated network (no NAT), a security group for the
 * VPC-attached Lambda, a database security group that admits Postgres from
 * that Lambda only (the branch inherits it from the cluster), and an
 * endpoint security group that admits HTTPS from it (the test adds a Secrets
 * Manager interface endpoint so the Lambda can read the cluster's secret).
 *
 * The branch lives for one hour, the shortest lifetime Aurora allows, so the
 * test can watch it expire.
 */
export const RdsBranchConnectInfra = Effect.gen(function* () {
  const network = yield* Network("BranchConnectNet", { cidrBlock: "10.58.0.0/16" });

  const lambdaSecurityGroup = yield* SecurityGroup("BranchConnectLambdaSecurityGroup", {
    vpcId: network.vpcId,
    description: "VPC-attached Lambda for the RDS.Connect branch fixture",
  });

  const dbSecurityGroup = yield* SecurityGroup("BranchConnectDbSecurityGroup", {
    vpcId: network.vpcId,
    description: "RDS.Connect branch fixture (Postgres from the Lambda SG)",
    ingress: [
      {
        ipProtocol: "tcp",
        fromPort: 5432,
        toPort: 5432,
        referencedGroupId: lambdaSecurityGroup.groupId,
        description: "Postgres from the RDS.Connect Lambda",
      },
    ],
  });

  const endpointSecurityGroup = yield* SecurityGroup("BranchConnectEndpointSecurityGroup", {
    vpcId: network.vpcId,
    description: "Secrets Manager endpoint (HTTPS from the Lambda SG)",
    ingress: [
      {
        ipProtocol: "tcp",
        fromPort: 443,
        toPort: 443,
        referencedGroupId: lambdaSecurityGroup.groupId,
        description: "HTTPS from the RDS.Connect Lambda",
      },
    ],
  });

  // A cluster with the Data API enabled can't be branched.
  const db = yield* RDS.Aurora("BranchConnectDb", {
    subnetIds: network.privateSubnetIds,
    securityGroupIds: [dbSecurityGroup.groupId],
    dataApi: false,
    enableIAMDatabaseAuthentication: true,
  });

  const branch = yield* RDS.Branch("BranchConnectBranch", {
    cluster: db.cluster,
    ttl: "1 hour",
    maxCapacity: 2,
  });

  return { network, lambdaSecurityGroup, endpointSecurityGroup, db, branch };
});
