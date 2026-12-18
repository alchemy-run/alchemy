import * as AWS from "@alchemy.run/aws";
import { Vpc } from "@alchemy.run/aws/EC2";
import { expect } from "@alchemy.run/test";
import * as EC2 from "@distilled.cloud/aws/ec2";
import * as Provider from "alchemy/Provider";
import { State } from "alchemy/State/State";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import { MinimumLogLevel } from "effect/References";
import * as Schedule from "effect/Schedule";
import { driftActions, repairDrift, waitForDrift } from "../drift.ts";
import * as Test from "./VpcTest.ts";

const { test } = Test.make({ providers: AWS.providers() });

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

test.provider(
  "create, update, delete vpc",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const vpc = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* Vpc("TestVpc", {
            cidrBlock: "10.0.0.0/16",
            enableDnsSupport: true,
            enableDnsHostnames: true,
          });
        }),
      );

      const actualVpc = yield* EC2.describeVpcs({
        VpcIds: [vpc.vpcId],
      });
      expect(actualVpc.Vpcs?.[0]?.VpcId).toEqual(vpc.vpcId);
      expect(actualVpc.Vpcs?.[0]?.CidrBlock).toEqual("10.0.0.0/16");
      expect(actualVpc.Vpcs?.[0]?.State).toEqual("available");

      yield* expectVpcAttribute({
        VpcId: vpc.vpcId,
        Attribute: "enableDnsSupport",
        Value: true,
      });

      yield* expectVpcAttribute({
        VpcId: vpc.vpcId,
        Attribute: "enableDnsHostnames",
        Value: true,
      });

      // Update VPC attributes
      const updatedVpc = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* Vpc("TestVpc", {
            cidrBlock: "10.0.0.0/16",
            enableDnsSupport: false,
            enableDnsHostnames: false,
          });
        }),
      );

      yield* expectVpcAttribute({
        VpcId: updatedVpc.vpcId,
        Attribute: "enableDnsSupport",
        Value: false,
      });

      yield* expectVpcAttribute({
        VpcId: updatedVpc.vpcId,
        Attribute: "enableDnsHostnames",
        Value: false,
      });

      yield* stack.destroy();

      yield* assertVpcDeleted(vpc.vpcId);
    }).pipe(logLevel),
  { tags: ["provider:aws", "provider:aws:ec2", "live"], timeout: 15 * 60_000 },
);

test.provider(
  "list enumerates the deployed vpc",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const deployed = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* Vpc("ListVpc", {
            cidrBlock: "10.0.0.0/16",
          });
        }),
      );

      const provider = yield* Provider.findProvider(Vpc);
      const all = yield* provider.list();

      expect(all.some((v) => v.vpcId === deployed.vpcId)).toBe(true);

      yield* stack.destroy();

      yield* assertVpcDeleted(deployed.vpcId);
    }).pipe(logLevel),
  { tags: ["provider:aws", "provider:aws:ec2", "live"], timeout: 15 * 60_000 },
);

test.provider(
  "recovers a created vpc whose output was not persisted",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const program = Effect.gen(function* () {
        return yield* Vpc("RecoveredVpc", {
          cidrBlock: "10.41.0.0/16",
        });
      });

      const first = yield* stack.deploy(program);

      // Simulate a deploy killed after CreateVpc returned: the row is left in
      // `creating` with no attributes, but the VPC (and its tags) exist.
      const state = yield* yield* State;
      const key = { stack: stack.name, stage: stack.stage, fqn: "RecoveredVpc" };
      const row = yield* state.get(key);
      if (row?.status !== "created") {
        return yield* Effect.die(new Error("Expected a created VPC row"));
      }
      const { attr: _attr, ...rest } = row;
      yield* state.set({ ...key, value: { ...rest, status: "creating" } });

      const recovered = yield* stack.deploy(program);
      expect(recovered.vpcId).toBe(first.vpcId);

      const owned = yield* EC2.describeVpcs({
        Filters: [
          { Name: "tag:alchemy::stack", Values: [stack.name] },
          { Name: "tag:alchemy::stage", Values: [stack.stage] },
          { Name: "tag:alchemy::id", Values: ["RecoveredVpc"] },
        ],
      });
      expect(owned.Vpcs?.map((vpc) => vpc.VpcId)).toEqual([first.vpcId]);

      yield* stack.destroy();

      yield* assertVpcDeleted(first.vpcId);
    }).pipe(logLevel),
  { tags: ["provider:aws", "provider:aws:ec2", "live"], timeout: 15 * 60_000 },
);

const expectVpcAttribute = Effect.fn(function* (props: {
  VpcId: string;
  Attribute: EC2.VpcAttributeName;
  Value: boolean;
}) {
  yield* EC2.describeVpcAttribute({
    VpcId: props.VpcId,
    Attribute: props.Attribute,
  }).pipe(
    Effect.tap(Effect.logDebug),
    Effect.flatMap((result: any) =>
      result[`${props.Attribute[0].toUpperCase()}${props.Attribute.slice(1)}`]?.Value ===
      props.Value
        ? Effect.succeed(result)
        : Effect.fail(new VpcAttributeStale()),
    ),
    Effect.retry({
      while: (e) => e._tag === "VpcAttributeStale",
      schedule: Schedule.max([Schedule.exponential(100), Schedule.recurs(8)]),
    }),
  );
});

class VpcAttributeStale extends Data.TaggedError("VpcAttributeStale") {}

class VpcStillExists extends Data.TaggedError("VpcStillExists") {}

export const assertVpcDeleted = Effect.fn(function* (vpcId: string) {
  yield* EC2.describeVpcs({
    VpcIds: [vpcId],
  }).pipe(
    Effect.flatMap(() => Effect.fail(new VpcStillExists())),
    Effect.retry({
      while: (e) => e._tag === "VpcStillExists",
      schedule: Schedule.max([Schedule.exponential(100), Schedule.recurs(8)]),
    }),
    Effect.catchTag("InvalidVpcID.NotFound", () => Effect.void),
  );
});

// #2688: the VPC networking providers had no `read`, so drift skipped them.
// Every one must read a fresh deploy as `unchanged` and report out-of-band
// changes to the settings it manages.
test.provider(
  "drift detects and repairs out-of-band networking changes",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const net = yield* stack.deploy(
        Effect.gen(function* () {
          const vpc = yield* Vpc("DriftVpc", {
            cidrBlock: "10.42.0.0/16",
            enableDnsSupport: true,
            enableDnsHostnames: true,
          });
          const subnet = yield* AWS.EC2.Subnet("DriftSubnet", {
            vpcId: vpc.vpcId,
            cidrBlock: "10.42.1.0/24",
            mapPublicIpOnLaunch: true,
          });
          const igw = yield* AWS.EC2.InternetGateway("DriftIgw", { vpcId: vpc.vpcId });
          const routeTable = yield* AWS.EC2.RouteTable("DriftRouteTable", {
            vpcId: vpc.vpcId,
            tags: { team: "declared" },
          });
          yield* AWS.EC2.Route("DriftRoute", {
            routeTableId: routeTable.routeTableId,
            destinationCidrBlock: "0.0.0.0/0",
            gatewayId: igw.internetGatewayId,
          });
          const association = yield* AWS.EC2.RouteTableAssociation("DriftAssociation", {
            routeTableId: routeTable.routeTableId,
            subnetId: subnet.subnetId,
          });
          const sg = yield* AWS.EC2.SecurityGroup("DriftSg", {
            vpcId: vpc.vpcId,
            description: "drift",
            tags: { team: "declared" },
          });
          return { vpc, subnet, igw, routeTable, association, sg };
        }),
      );
      const allUnchanged = (actions: Record<string, string | undefined>) =>
        Object.values(actions).every((action) => action === "unchanged");
      expect(allUnchanged(yield* driftActions(stack))).toBe(true);

      yield* EC2.modifyVpcAttribute({
        VpcId: net.vpc.vpcId,
        EnableDnsHostnames: { Value: false },
      });
      yield* EC2.modifySubnetAttribute({
        SubnetId: net.subnet.subnetId,
        MapPublicIpOnLaunch: { Value: false },
      });
      yield* EC2.createTags({
        Resources: [net.routeTable.routeTableId, net.sg.groupId],
        Tags: [{ Key: "team", Value: "out-of-band" }],
      });
      yield* EC2.deleteRoute({
        RouteTableId: net.routeTable.routeTableId,
        DestinationCidrBlock: "0.0.0.0/0",
      });

      expect((yield* waitForDrift(stack, "DriftVpc", "drifted"))?.attr?.enableDnsHostnames).toBe(
        false,
      );
      expect(
        (yield* waitForDrift(stack, "DriftSubnet", "drifted"))?.attr?.mapPublicIpOnLaunch,
      ).toBe(false);
      expect((yield* waitForDrift(stack, "DriftRouteTable", "drifted"))?.attr?.tags?.team).toBe(
        "out-of-band",
      );
      expect((yield* waitForDrift(stack, "DriftSg", "drifted"))?.attr?.tags?.team).toBe(
        "out-of-band",
      );
      expect((yield* waitForDrift(stack, "DriftRoute", "missing"))?.action).toBe("missing");

      yield* repairDrift(stack);
      const after = yield* driftActions(stack).pipe(
        Effect.repeat({ until: allUnchanged, schedule: Schedule.spaced("2 seconds"), times: 15 }),
      );
      expect(allUnchanged(after)).toBe(true);
      yield* expectVpcAttribute({
        VpcId: net.vpc.vpcId,
        Attribute: "enableDnsHostnames",
        Value: true,
      });
      const subnet = yield* EC2.describeSubnets({ SubnetIds: [net.subnet.subnetId] });
      expect(subnet.Subnets?.[0]?.MapPublicIpOnLaunch).toBe(true);
      const routes = yield* EC2.describeRouteTables({
        RouteTableIds: [net.routeTable.routeTableId],
      });
      expect(
        routes.RouteTables?.[0]?.Routes?.find((r) => r.DestinationCidrBlock === "0.0.0.0/0")
          ?.GatewayId,
      ).toBe(net.igw.internetGatewayId);

      yield* stack.destroy();
      yield* assertVpcDeleted(net.vpc.vpcId);
    }).pipe(logLevel),
  { tags: ["provider:aws", "provider:aws:ec2", "live"], timeout: 420_000 },
);

// #4080: drift repairs from the props saved in state, which hold the ids the
// last deploy resolved. A recreated VPC gets a new id, so everything in it has
// to be recreated in the new VPC, not the one that is gone.
test.provider(
  "drift repair recreates a lost vpc and the resources in it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const program = Effect.gen(function* () {
        const vpc = yield* Vpc("LostVpc", { cidrBlock: "10.43.0.0/16" });
        const subnet = yield* AWS.EC2.Subnet("LostSubnet", {
          vpcId: vpc.vpcId,
          cidrBlock: "10.43.1.0/24",
        });
        const igw = yield* AWS.EC2.InternetGateway("LostIgw", { vpcId: vpc.vpcId });
        const routeTable = yield* AWS.EC2.RouteTable("LostRouteTable", { vpcId: vpc.vpcId });
        yield* AWS.EC2.Route("LostRoute", {
          routeTableId: routeTable.routeTableId,
          destinationCidrBlock: "0.0.0.0/0",
          gatewayId: igw.internetGatewayId,
        });
        const association = yield* AWS.EC2.RouteTableAssociation("LostAssociation", {
          routeTableId: routeTable.routeTableId,
          subnetId: subnet.subnetId,
        });
        const sg = yield* AWS.EC2.SecurityGroup("LostSg", {
          vpcId: vpc.vpcId,
          description: "lost",
        });
        return { vpc, subnet, igw, routeTable, association, sg };
      });
      const lost = yield* stack.deploy(program);

      yield* EC2.disassociateRouteTable({ AssociationId: lost.association.associationId });
      yield* EC2.deleteRouteTable({ RouteTableId: lost.routeTable.routeTableId });
      yield* EC2.detachInternetGateway({
        InternetGatewayId: lost.igw.internetGatewayId,
        VpcId: lost.vpc.vpcId,
      });
      yield* EC2.deleteInternetGateway({ InternetGatewayId: lost.igw.internetGatewayId });
      yield* EC2.deleteSubnet({ SubnetId: lost.subnet.subnetId });
      yield* EC2.deleteSecurityGroup({ GroupId: lost.sg.groupId });
      yield* EC2.deleteVpc({ VpcId: lost.vpc.vpcId });
      yield* assertVpcDeleted(lost.vpc.vpcId);

      const allAre = (expected: string) => (actions: Record<string, string | undefined>) =>
        Object.values(actions).every((action) => action === expected);
      const missing = yield* driftActions(stack).pipe(
        Effect.repeat({
          until: allAre("missing"),
          schedule: Schedule.spaced("2 seconds"),
          times: 15,
        }),
      );
      expect(missing).toEqual({
        LostVpc: "missing",
        LostSubnet: "missing",
        LostIgw: "missing",
        LostRouteTable: "missing",
        LostRoute: "missing",
        LostAssociation: "missing",
        LostSg: "missing",
      });

      const repaired = yield* repairDrift(stack);
      expect(
        Object.values(repaired.resources).every((resource) => resource.action === "recreated"),
      ).toBe(true);
      const vpcId: string = repaired.resources.LostVpc!.attr.vpcId;
      expect(vpcId).not.toBe(lost.vpc.vpcId);

      const subnets = yield* EC2.describeSubnets({
        SubnetIds: [repaired.resources.LostSubnet!.attr.subnetId],
      });
      expect(subnets.Subnets?.[0]?.VpcId).toBe(vpcId);
      const gateways = yield* EC2.describeInternetGateways({
        InternetGatewayIds: [repaired.resources.LostIgw!.attr.internetGatewayId],
      });
      expect(gateways.InternetGateways?.[0]?.Attachments?.[0]?.VpcId).toBe(vpcId);
      const groups = yield* EC2.describeSecurityGroups({
        GroupIds: [repaired.resources.LostSg!.attr.groupId],
      });
      expect(groups.SecurityGroups?.[0]?.VpcId).toBe(vpcId);
      const routeTables = yield* EC2.describeRouteTables({
        RouteTableIds: [repaired.resources.LostRouteTable!.attr.routeTableId],
      });
      const routeTable = routeTables.RouteTables?.[0];
      expect(routeTable?.VpcId).toBe(vpcId);
      expect(
        routeTable?.Routes?.find((route) => route.DestinationCidrBlock === "0.0.0.0/0")?.GatewayId,
      ).toBe(repaired.resources.LostIgw!.attr.internetGatewayId);
      expect(routeTable?.Associations?.map((association) => association.SubnetId)).toEqual([
        repaired.resources.LostSubnet!.attr.subnetId,
      ]);

      // The repair saved the ids it used, so the program has nothing left to do.
      const after = yield* driftActions(stack).pipe(
        Effect.repeat({
          until: allAre("unchanged"),
          schedule: Schedule.spaced("2 seconds"),
          times: 15,
        }),
      );
      expect(allAre("unchanged")(after)).toBe(true);
      const plan = yield* stack.plan(program);
      expect(Object.values(plan.resources).map((resource) => resource.action)).toEqual(
        Object.values(plan.resources).map(() => "noop"),
      );

      yield* stack.destroy();
      yield* assertVpcDeleted(vpcId);
    }).pipe(logLevel),
  { tags: ["provider:aws", "provider:aws:ec2", "live"], timeout: 420_000 },
);
