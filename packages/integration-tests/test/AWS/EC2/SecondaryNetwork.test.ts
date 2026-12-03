import * as AWS from "@alchemy.run/aws";
import { SecondaryNetwork, SecondarySubnet } from "@alchemy.run/aws/EC2";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as ec2 from "@distilled.cloud/aws/ec2";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";

const { test } = Test.make({ providers: AWS.providers() });

// `virtual-edge` secondary networks need the EC2 at the edge preview; an
// enrolled account sets this and skips the probe below.
const enrolled = !!process.env.AWS_TEST_VIRTUAL_EDGE_NETWORK;

/** The network as EC2 reports it, or `undefined` once it is gone. */
const observeNetwork = (secondaryNetworkId: string) =>
  ec2.describeSecondaryNetworks({ SecondaryNetworkIds: [secondaryNetworkId] }).pipe(
    Effect.map((page) =>
      page.SecondaryNetworks?.find((network) => network.State !== "delete-complete"),
    ),
    Effect.catchTag("InvalidSecondaryNetworkId.NotFound", () => Effect.undefined),
  );

/** The subnet as EC2 reports it, or `undefined` once it is gone. */
const observeSubnet = (secondarySubnetId: string) =>
  ec2.describeSecondarySubnets({ SecondarySubnetIds: [secondarySubnetId] }).pipe(
    Effect.map((page) =>
      page.SecondarySubnets?.find((subnet) => subnet.State !== "delete-complete"),
    ),
    Effect.catchTag("InvalidSecondarySubnetId.NotFound", () => Effect.undefined),
  );

const tagsOf = (tags: ec2.Tag[] | undefined) =>
  Object.fromEntries((tags ?? []).map((tag) => [tag.Key, tag.Value]));

describe.sequential(
  "AWS.EC2.SecondaryNetwork",
  { tags: ["provider:aws", "provider:aws:ec2", "live"] },
  () => {
    test.provider(
      "rdma network and subnet: create, update tags, replace the subnet, look up, delete",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();

          const zone = (yield* ec2.describeAvailabilityZones({})).AvailabilityZones?.find(
            (az) => az.State === "available",
          )?.ZoneName;
          expect(zone).toBeDefined();

          const program = (props: { tags: Record<string, string>; subnetCidr: string }) =>
            Effect.gen(function* () {
              const network = yield* SecondaryNetwork("Network", {
                networkType: "rdma",
                ipv4CidrBlock: "10.200.0.0/24",
                tags: props.tags,
              });
              const subnet = yield* SecondarySubnet("Subnet", {
                secondaryNetworkId: network.secondaryNetworkId,
                ipv4CidrBlock: props.subnetCidr,
                availabilityZone: zone,
                tags: props.tags,
              });
              return {
                networkId: network.secondaryNetworkId,
                networkArn: network.secondaryNetworkArn,
                subnetId: subnet.secondarySubnetId,
                subnetCidr: subnet.ipv4CidrBlock,
              };
            });

          const initial = { tags: { purpose: "alchemy-test" }, subnetCidr: "10.200.0.0/28" };
          const created = yield* stack.deploy(program(initial));

          // Out-of-band: both exist as deployed.
          const network = yield* observeNetwork(created.networkId);
          expect(network).toMatchObject({
            Type: "rdma",
            State: "create-complete",
            Ipv4CidrBlockAssociations: [expect.objectContaining({ CidrBlock: "10.200.0.0/24" })],
          });
          expect(tagsOf(network?.Tags)).toMatchObject({ purpose: "alchemy-test" });
          expect(created.networkArn).toBe(network?.SecondaryNetworkArn);
          const subnet = yield* observeSubnet(created.subnetId);
          expect(subnet).toMatchObject({
            SecondaryNetworkId: created.networkId,
            SecondaryNetworkType: "rdma",
            AvailabilityZone: zone,
            State: "create-complete",
          });
          expect(created.subnetCidr).toBe("10.200.0.0/28");

          // An unchanged redeploy plans nothing.
          const idle = yield* stack.plan(program(initial));
          expect(idle.resources.Network?.action).toBe("noop");
          expect(idle.resources.Subnet?.action).toBe("noop");

          // Tags update in place; a new subnet CIDR replaces the subnet.
          const changed = {
            tags: { purpose: "alchemy-test", updated: "true" },
            subnetCidr: "10.200.0.16/28",
          };
          const plan = yield* stack.plan(program(changed));
          expect(plan.resources.Network?.action).toBe("update");
          expect(plan.resources.Subnet?.action).toBe("replace");

          const updated = yield* stack.deploy(program(changed));
          expect(updated.networkId).toBe(created.networkId);
          expect(updated.subnetId).not.toBe(created.subnetId);
          expect(updated.subnetCidr).toBe("10.200.0.16/28");
          expect(tagsOf((yield* observeNetwork(updated.networkId))?.Tags)).toMatchObject({
            updated: "true",
          });
          expect(tagsOf((yield* observeSubnet(updated.subnetId))?.Tags)).toMatchObject({
            updated: "true",
          });
          expect(yield* observeSubnet(created.subnetId)).toBeUndefined();

          // Lookups find the network and subnet by id.
          const looked = yield* stack.deploy(
            Effect.gen(function* () {
              const outputs = yield* program(changed);
              const network = SecondaryNetwork.lookup({ secondaryNetworkId: updated.networkId });
              const subnet = SecondarySubnet.lookup({ secondarySubnetId: updated.subnetId });
              return {
                ...outputs,
                lookedUpNetworkCidr: network.ipv4CidrBlock,
                lookedUpSubnetNetwork: subnet.secondaryNetworkId,
              };
            }),
          );
          expect(looked.lookedUpNetworkCidr).toBe("10.200.0.0/24");
          expect(looked.lookedUpSubnetNetwork).toBe(updated.networkId);

          yield* stack.destroy();

          expect(yield* observeSubnet(updated.subnetId)).toBeUndefined();
          expect(yield* observeNetwork(updated.networkId)).toBeUndefined();
        }),
      { timeout: 400_000 },
    );

    // Ungated probe: without the EC2 at the edge preview, EC2 refuses a
    // `virtual-edge` network with a typed InvalidParameterValue.
    test.provider.skipIf(enrolled)(
      "a virtual-edge network fails with InvalidParameterValue without preview access",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();
          const exit = yield* Effect.exit(
            stack.deploy(
              Effect.gen(function* () {
                const network = yield* SecondaryNetwork("EdgeNetwork", {
                  networkType: "virtual-edge",
                  ipv4CidrBlock: "10.201.0.0/24",
                });
                return { id: network.secondaryNetworkId };
              }),
            ),
          );
          expect(Exit.isFailure(exit)).toBe(true);
          if (Exit.isFailure(exit)) {
            expect(Cause.pretty(exit.cause)).toContain("InvalidParameterValue");
          }
          yield* stack.destroy();
        }),
      { timeout: 120_000 },
    );
  },
);
