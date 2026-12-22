import * as AWS from "@alchemy.run/aws";
import {
  amazonLinux2023,
  EIP,
  EIPAssociation,
  Instance,
  InternetGateway,
  Subnet,
  Vpc,
} from "@alchemy.run/aws/EC2";
import { expect } from "@alchemy.run/test";
import * as ec2 from "@distilled.cloud/aws/ec2";
import * as Effect from "effect/Effect";
import { MinimumLogLevel } from "effect/References";
import * as Result from "effect/Result";
import { assertEipGone, assertInstanceTerminated, assertVpcGone } from "./Gone.ts";
import * as Test from "./VpcTest.ts";

const { test } = Test.make({ providers: AWS.providers() });

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

const addressOf = (allocationId: string) =>
  ec2
    .describeAddresses({ AllocationIds: [allocationId] })
    .pipe(Effect.map((result) => result.Addresses![0]!));

/** Two instances and an address, which `on` gives to one of them. */
const app = (on: "A" | "B" | undefined, second?: { allowReassociation?: boolean }) =>
  Effect.gen(function* () {
    const vpc = yield* Vpc("AssociationVpc", { cidrBlock: "10.91.0.0/16" });
    const gateway = yield* InternetGateway("AssociationGateway", { vpcId: vpc.vpcId });
    const subnet = yield* Subnet("AssociationSubnet", {
      vpcId: vpc.vpcId,
      cidrBlock: "10.91.1.0/24",
    });
    const props = {
      imageId: amazonLinux2023(),
      instanceType: "t3.micro",
      subnetId: subnet.subnetId,
      // EC2 refuses the association while the VPC has no internet gateway.
      tags: { gateway: gateway.internetGatewayId },
    };
    const a = yield* Instance("InstanceA", props);
    const b = yield* Instance("InstanceB", props);
    const eip = yield* EIP("AssociatedEip", {});
    if (on !== undefined) {
      yield* EIPAssociation("Association", {
        allocationId: eip.allocationId,
        instanceId: (on === "A" ? a : b).instanceId,
      });
    }
    if (second !== undefined) {
      yield* EIPAssociation("Second", {
        allocationId: eip.allocationId,
        instanceId: a.instanceId,
        ...second,
      });
    }
    return { a: a.instanceId, b: b.instanceId, allocationId: eip.allocationId, vpcId: vpc.vpcId };
  });

test.provider(
  "associates an address, moves it in place, and won't take one in use",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const { a, b, allocationId, vpcId } = yield* stack.deploy(app("A"));
      expect((yield* addressOf(allocationId)).InstanceId).toBe(a);

      const same = yield* stack.plan(app("A"));
      expect(same.resources.Association?.action).toBe("noop");

      // Another instance gets the same address without a replacement.
      const move = yield* stack.plan(app("B"));
      expect(move.resources.Association?.action).toBe("update");
      yield* stack.deploy(app("B"));
      expect((yield* addressOf(allocationId)).InstanceId).toBe(b);

      // A second association fails and leaves the address where it is.
      const refused = yield* stack.deploy(app("B", {})).pipe(Effect.result);
      expect(Result.isFailure(refused)).toBe(true);
      if (Result.isFailure(refused)) expect(refused.failure._tag).toBe("EIPAlreadyAssociated");
      expect((yield* addressOf(allocationId)).InstanceId).toBe(b);

      // Unless it's told to take it. The first association's delete then finds
      // its own gone, and must not touch this one.
      yield* stack.deploy(app("B", { allowReassociation: true }));
      expect((yield* addressOf(allocationId)).InstanceId).toBe(a);
      yield* stack.deploy(app(undefined, { allowReassociation: true }));
      expect((yield* addressOf(allocationId)).InstanceId).toBe(a);

      // Removed out of band, it comes back.
      const { AssociationId } = yield* addressOf(allocationId);
      yield* ec2.disassociateAddress({ AssociationId });
      yield* stack.deploy(app("A"));
      expect((yield* addressOf(allocationId)).InstanceId).toBe(a);

      yield* stack.destroy();
      yield* assertEipGone(allocationId);
      yield* assertInstanceTerminated(a);
      yield* assertInstanceTerminated(b);
      yield* assertVpcGone(vpcId);
    }).pipe(Effect.ensuring(stack.destroy().pipe(Effect.ignore)), logLevel),
  { tags: ["provider:aws", "provider:aws:ec2", "live"], timeout: 600_000 },
);
