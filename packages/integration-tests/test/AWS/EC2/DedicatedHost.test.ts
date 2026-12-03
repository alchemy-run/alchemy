import * as AWS from "@alchemy.run/aws";
import { amazonLinux2023, DedicatedHost, Instance, Subnet, Vpc } from "@alchemy.run/aws/EC2";
import { describe, expect } from "@alchemy.run/test";
import * as ec2 from "@distilled.cloud/aws/ec2";
import * as Effect from "effect/Effect";
import { assertInstanceTerminated, assertVpcGone } from "./Gone.ts";
import * as Test from "./VpcTest.ts";

const { test } = Test.make({ providers: AWS.providers() });

/** The host as EC2 reports it. Released hosts stay listed for a while. */
const observeHost = (hostId: string) =>
  ec2
    .describeHosts({ HostIds: [hostId] })
    .pipe(Effect.map((page) => page.Hosts?.find((host) => host.HostId === hostId)));

const tagsOf = (tags: ec2.Tag[] | undefined) =>
  Object.fromEntries((tags ?? []).map((tag) => [tag.Key, tag.Value]));

// A t3 host is billed per second while allocated (60 s minimum); the test
// holds one for a few minutes.
describe.sequential(
  "AWS.EC2.DedicatedHost",
  { tags: ["provider:aws", "provider:aws:ec2", "live"] },
  () => {
    test.provider(
      "host with an instance placed on it: allocate, update in place, release",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();

          const zone = (yield* ec2.describeAvailabilityZones({})).AvailabilityZones?.find(
            (az) => az.State === "available",
          )?.ZoneName;
          expect(zone).toBeDefined();
          const imageId = amazonLinux2023();

          const program = (props: { tags: Record<string, string>; autoPlacement: "on" | "off" }) =>
            Effect.gen(function* () {
              const vpc = yield* Vpc("HostVpc", { cidrBlock: "10.0.0.0/16" });
              const subnet = yield* Subnet("HostSubnet", {
                vpcId: vpc.vpcId,
                cidrBlock: "10.0.1.0/24",
                availabilityZone: zone,
              });
              const host = yield* DedicatedHost("Host", {
                availabilityZone: zone,
                instanceFamily: "t3",
                autoPlacement: props.autoPlacement,
                tags: props.tags,
              });
              const instance = yield* Instance("HostInstance", {
                imageId,
                instanceType: "t3.micro",
                subnetId: subnet.subnetId,
                hostId: host.hostId,
              });
              return {
                vpcId: vpc.vpcId,
                hostId: host.hostId,
                hostArn: host.hostArn,
                hostFamily: host.instanceFamily,
                instanceId: instance.instanceId,
                instanceHostId: instance.hostId,
              };
            });

          const initial = { tags: { purpose: "alchemy-test" }, autoPlacement: "off" } as const;
          const created = yield* stack.deploy(program(initial));

          // Out-of-band: the host is allocated and the instance runs on it.
          const host = yield* observeHost(created.hostId);
          expect(host).toMatchObject({
            State: "available",
            AvailabilityZone: zone,
            AutoPlacement: "off",
            HostProperties: expect.objectContaining({ InstanceFamily: "t3" }),
          });
          expect(tagsOf(host?.Tags)).toMatchObject({ purpose: "alchemy-test" });
          expect(host?.Instances?.map((instance) => instance.InstanceId)).toContain(
            created.instanceId,
          );
          expect(created.hostArn).toContain(`:dedicated-host/${created.hostId}`);
          expect(created.hostFamily).toBe("t3");
          const placement = (yield* ec2.describeInstances({ InstanceIds: [created.instanceId] }))
            .Reservations?.[0]?.Instances?.[0]?.Placement;
          expect(placement).toMatchObject({ HostId: created.hostId, Tenancy: "host" });
          expect(created.instanceHostId).toBe(created.hostId);

          // An unchanged redeploy plans nothing.
          const idle = yield* stack.plan(program(initial));
          expect(idle.resources.Host?.action).toBe("noop");
          expect(idle.resources.HostInstance?.action).toBe("noop");

          // Auto-placement and tags update the host in place; the instance stays.
          const changed = {
            tags: { purpose: "alchemy-test", updated: "true" },
            autoPlacement: "on",
          } as const;
          const plan = yield* stack.plan(program(changed));
          expect(plan.resources.Host?.action).toBe("update");
          expect(plan.resources.HostInstance?.action).toBe("noop");

          const updated = yield* stack.deploy(program(changed));
          expect(updated.hostId).toBe(created.hostId);
          expect(updated.instanceId).toBe(created.instanceId);
          const modified = yield* observeHost(updated.hostId);
          expect(modified?.AutoPlacement).toBe("on");
          expect(tagsOf(modified?.Tags)).toMatchObject({ updated: "true" });

          yield* stack.destroy();

          // The instance is terminated, then the host released, so billing stops.
          yield* assertInstanceTerminated(created.instanceId);
          expect((yield* observeHost(created.hostId))?.State).toMatch(/^released/);
          yield* assertVpcGone(created.vpcId);
        }),
      { timeout: 600_000 },
    );
  },
);
