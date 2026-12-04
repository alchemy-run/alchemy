import * as AWS from "@alchemy.run/aws";
import {
  InternetGateway,
  RouteTable,
  SecurityGroup,
  Subnet,
  Vpc,
  VpcEndpoint,
} from "@alchemy.run/aws/EC2";
import { AWSEnvironment } from "@alchemy.run/aws/Environment";
import { expect } from "@alchemy.run/test";
import * as ec2 from "@distilled.cloud/aws/ec2";
import * as Effect from "effect/Effect";
import { MinimumLogLevel } from "effect/References";
import * as Schedule from "effect/Schedule";
import {
  assertInternetGatewayGone,
  assertRouteTableGone,
  assertSecurityGroupGone,
  assertSubnetGone,
  assertVpcGone,
} from "./Gone.ts";
import * as Test from "./VpcTest.ts";

const { test } = Test.make({ providers: AWS.providers() });

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

const tagsOf = (tags: ec2.Tag[] | undefined) =>
  Object.fromEntries((tags ?? []).map((t) => [t.Key ?? "", t.Value ?? ""]));

/**
 * A network created by another tool (Pulumi, the console): no Alchemy tags,
 * so only its ids can identify it.
 */
const createForeignNetwork = Effect.fn(function* (region: string) {
  const foreign = [{ Key: "managed-by", Value: "another-tool" }];
  const vpc = (yield* ec2.createVpc({
    CidrBlock: "10.42.0.0/16",
    TagSpecifications: [{ ResourceType: "vpc", Tags: foreign }],
  })).Vpc!;
  const vpcId = vpc.VpcId!;
  yield* ec2.describeVpcs({ VpcIds: [vpcId] }).pipe(
    Effect.flatMap((r) =>
      r.Vpcs?.[0]?.State === "available" ? Effect.void : Effect.fail("pending" as const),
    ),
    Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: 15 }),
  );
  const subnetId = (yield* ec2.createSubnet({
    VpcId: vpcId,
    CidrBlock: "10.42.1.0/24",
    TagSpecifications: [{ ResourceType: "subnet", Tags: foreign }],
  })).Subnet!.SubnetId!;
  const routeTableId = (yield* ec2.createRouteTable({
    VpcId: vpcId,
    TagSpecifications: [{ ResourceType: "route-table", Tags: foreign }],
  })).RouteTable!.RouteTableId!;
  const internetGatewayId = (yield* ec2.createInternetGateway({
    TagSpecifications: [{ ResourceType: "internet-gateway", Tags: foreign }],
  })).InternetGateway!.InternetGatewayId!;
  yield* ec2.attachInternetGateway({ InternetGatewayId: internetGatewayId, VpcId: vpcId });
  const groupId = (yield* ec2.createSecurityGroup({
    GroupName: "foreign-sg",
    Description: "created by another tool",
    VpcId: vpcId,
    TagSpecifications: [{ ResourceType: "security-group", Tags: foreign }],
  })).GroupId!;
  const vpcEndpointId = (yield* ec2.createVpcEndpoint({
    VpcId: vpcId,
    ServiceName: `com.amazonaws.${region}.s3`,
    VpcEndpointType: "Gateway",
    RouteTableIds: [routeTableId],
    TagSpecifications: [{ ResourceType: "vpc-endpoint", Tags: foreign }],
  })).VpcEndpoint!.VpcEndpointId!;
  return { vpcId, subnetId, routeTableId, internetGatewayId, groupId, vpcEndpointId };
});

type ForeignNetwork = Effect.Success<ReturnType<typeof createForeignNetwork>>;

/** Best-effort teardown in case the test fails before `stack.destroy()`. */
const deleteForeignNetwork = (n: ForeignNetwork) =>
  Effect.gen(function* () {
    yield* ec2.deleteVpcEndpoints({ VpcEndpointIds: [n.vpcEndpointId] }).pipe(Effect.ignore);
    yield* ec2.deleteSecurityGroup({ GroupId: n.groupId }).pipe(Effect.ignore);
    yield* ec2
      .detachInternetGateway({ InternetGatewayId: n.internetGatewayId, VpcId: n.vpcId })
      .pipe(Effect.ignore);
    yield* ec2
      .deleteInternetGateway({ InternetGatewayId: n.internetGatewayId })
      .pipe(Effect.ignore);
    yield* ec2.deleteSubnet({ SubnetId: n.subnetId }).pipe(Effect.ignore);
    yield* ec2.deleteRouteTable({ RouteTableId: n.routeTableId }).pipe(Effect.ignore);
    yield* ec2
      .deleteVpc({ VpcId: n.vpcId })
      .pipe(Effect.retry({ schedule: Schedule.spaced("5 seconds"), times: 12 }), Effect.ignore);
  });

// https://github.com/alchemy-run/alchemy/issues/2953
test.provider(
  "adopts a network another tool created by its ids",
  (stack) =>
    Effect.gen(function* () {
      const { region } = yield* AWSEnvironment.current;
      yield* stack.destroy();

      const foreign = yield* createForeignNetwork(region);
      yield* Effect.addFinalizer(() => deleteForeignNetwork(foreign));

      const network = (ids: Partial<ForeignNetwork>, subnetCidr = "10.42.1.0/24") =>
        Effect.gen(function* () {
          const vpc = yield* Vpc("Network", { vpcId: ids.vpcId, cidrBlock: "10.42.0.0/16" });
          const subnet = yield* Subnet("Subnet", {
            subnetId: ids.subnetId,
            vpcId: vpc.vpcId,
            cidrBlock: subnetCidr,
          });
          const routeTable = yield* RouteTable("Routes", {
            routeTableId: ids.routeTableId,
            vpcId: vpc.vpcId,
          });
          const igw = yield* InternetGateway("Gateway", {
            internetGatewayId: ids.internetGatewayId,
            vpcId: vpc.vpcId,
          });
          const sg = yield* SecurityGroup("Group", {
            groupId: ids.groupId,
            vpcId: vpc.vpcId,
            groupName: "foreign-sg",
            description: "created by another tool",
          });
          const endpoint = yield* VpcEndpoint("S3", {
            vpcEndpointId: ids.vpcEndpointId,
            vpcId: vpc.vpcId,
            serviceName: `com.amazonaws.${region}.s3`,
            vpcEndpointType: "Gateway",
            routeTableIds: [routeTable.routeTableId],
          });
          return {
            vpcId: vpc.vpcId,
            subnetId: subnet.subnetId,
            routeTableId: routeTable.routeTableId,
            internetGatewayId: igw.internetGatewayId,
            groupId: sg.groupId,
            vpcEndpointId: endpoint.vpcEndpointId,
          };
        });

      // A first deploy with no state takes over the existing network instead
      // of creating a second one.
      const adopted = yield* stack.deploy(network(foreign));
      expect(adopted).toEqual(foreign);

      // Each resource now carries this stack's ownership tags.
      const vpcTags = tagsOf(
        (yield* ec2.describeVpcs({ VpcIds: [foreign.vpcId] })).Vpcs?.[0]?.Tags,
      );
      expect(vpcTags["alchemy::id"]).toBe("Network");
      const subnetTags = tagsOf(
        (yield* ec2.describeSubnets({ SubnetIds: [foreign.subnetId] })).Subnets?.[0]?.Tags,
      );
      expect(subnetTags["alchemy::id"]).toBe("Subnet");
      const rtTags = tagsOf(
        (yield* ec2.describeRouteTables({ RouteTableIds: [foreign.routeTableId] })).RouteTables?.[0]
          ?.Tags,
      );
      expect(rtTags["alchemy::id"]).toBe("Routes");
      const igwTags = tagsOf(
        (yield* ec2.describeInternetGateways({ InternetGatewayIds: [foreign.internetGatewayId] }))
          .InternetGateways?.[0]?.Tags,
      );
      expect(igwTags["alchemy::id"]).toBe("Gateway");
      const sgTags = tagsOf(
        (yield* ec2.describeSecurityGroups({ GroupIds: [foreign.groupId] })).SecurityGroups?.[0]
          ?.Tags,
      );
      expect(sgTags["alchemy::id"]).toBe("Group");
      const endpointTags = tagsOf(
        (yield* ec2.describeVpcEndpoints({ VpcEndpointIds: [foreign.vpcEndpointId] }))
          .VpcEndpoints?.[0]?.Tags,
      );
      expect(endpointTags["alchemy::id"]).toBe("S3");

      // Only the adopted VPC exists at this CIDR: no second network.
      const sameCidr = yield* ec2.describeVpcs({
        Filters: [
          { Name: "cidr-block", Values: ["10.42.0.0/16"] },
          { Name: "tag:alchemy::id", Values: ["Network"] },
        ],
      });
      expect((sameCidr.Vpcs ?? []).map((v) => v.VpcId)).toEqual([foreign.vpcId]);

      // Redeploying is stable: no replacement, same ids.
      const again = yield* stack.deploy(network(foreign));
      expect(again).toEqual(foreign);

      // Dropping the ids after adoption keeps the adopted resources, and
      // pinning them again is a no-op.
      expect(yield* stack.deploy(network({}))).toEqual(foreign);
      expect(yield* stack.deploy(network(foreign))).toEqual(foreign);

      // A change that replaces an adopted resource creates a new one, even
      // while its id still names the adopted one: a pin never re-adopts the
      // generation being replaced.
      const replaced = yield* stack.deploy(network(foreign, "10.42.2.0/24"));
      expect(replaced).toEqual({ ...foreign, subnetId: replaced.subnetId });
      expect(replaced.subnetId).not.toBe(foreign.subnetId);
      expect(
        (yield* ec2.describeSubnets({ SubnetIds: [replaced.subnetId] })).Subnets?.[0]?.CidrBlock,
      ).toBe("10.42.2.0/24");
      yield* assertSubnetGone(foreign.subnetId);

      // The stale pin doesn't replace again.
      expect(yield* stack.deploy(network(foreign, "10.42.2.0/24"))).toEqual(replaced);

      // Destroy deletes the network.
      yield* stack.destroy();
      yield* assertSecurityGroupGone(foreign.groupId);
      yield* assertInternetGatewayGone(foreign.internetGatewayId);
      yield* assertSubnetGone(replaced.subnetId);
      yield* assertRouteTableGone(foreign.routeTableId);
      yield* assertVpcGone(foreign.vpcId);

      // An id that no longer exists fails instead of creating a new VPC.
      const error = yield* stack
        .deploy(
          Effect.gen(function* () {
            return yield* Vpc("Network", { vpcId: foreign.vpcId, cidrBlock: "10.42.0.0/16" });
          }),
        )
        .pipe(Effect.flip);
      expect(error._tag).toBe("AdoptedVpcNotFound");
      yield* stack.destroy();
    }).pipe(logLevel),
  { tags: ["provider:aws", "provider:aws:ec2", "live"], timeout: 600_000 },
);
