import * as Azure from "@alchemy.run/azure";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as network from "@distilled.cloud/azure/network";
import * as resources from "@distilled.cloud/azure/resources";
import * as Effect from "effect/Effect";
import { logLevel, subscriptionId, tags, untilGone, withPublicIps } from "./helpers.ts";

const { test } = Test.make({ providers: Azure.providers() });

const getNic = (resourceGroupName: string, networkInterfaceName: string) =>
  Effect.flatMap(subscriptionId, (subscriptionId) =>
    network.GetNetworkInterface({
      subscriptionId,
      resourceGroupName,
      networkInterfaceName,
    }),
  );

// NICs are free; the Standard public IP is ~$0.005/hour for a few minutes.
const program = (props: { staticIp: boolean; tags: Record<string, string> }) =>
  Effect.gen(function* () {
    const group = yield* Azure.Resources.ResourceGroup("Group", {
      location: "eastus",
    });
    const vnet = yield* Azure.Network.VirtualNetwork("Vnet", {
      resourceGroup: group.resourceGroupName,
      addressPrefixes: ["10.0.0.0/16"],
    });
    const subnet = yield* Azure.Network.Subnet("App", {
      resourceGroup: group.resourceGroupName,
      virtualNetwork: vnet.virtualNetworkName,
      addressPrefix: "10.0.1.0/24",
    });
    const nsg = yield* Azure.Network.NetworkSecurityGroup("Nsg", {
      resourceGroup: group.resourceGroupName,
    });
    const ip = yield* Azure.Network.PublicIpAddress("VmIp", {
      resourceGroup: group.resourceGroupName,
    });
    const nic = yield* Azure.Network.NetworkInterface("Vm", {
      resourceGroup: group.resourceGroupName,
      ipConfigurations: [
        props.staticIp
          ? {
              subnetId: subnet.subnetId,
              privateIpAddress: "10.0.1.10",
              publicIpAddressId: ip.publicIpAddressId,
            }
          : { subnetId: subnet.subnetId },
      ],
      networkSecurityGroupId: props.staticIp ? nsg.networkSecurityGroupId : undefined,
      tags: props.tags,
    });
    return { group, subnet, nsg, ip, nic };
  });

test.provider(
  "create, update, and delete a network interface",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const { group, subnet, nic } = yield* stack.deploy(
        program({ staticIp: false, tags: { env: "test" } }),
      );
      expect(nic.privateIpAddress).toMatch(/^10\.0\.1\.\d+$/);
      const observed = yield* getNic(group.resourceGroupName, nic.networkInterfaceName);
      expect(observed.properties?.provisioningState).toEqual("Succeeded");
      const config = observed.properties?.ipConfigurations?.[0]?.properties;
      expect(config?.privateIPAllocationMethod).toEqual("Dynamic");
      expect(config?.subnet?.id?.toLowerCase()).toEqual(subnet.subnetId.toLowerCase());
      expect(config?.publicIPAddress).toBeUndefined();
      expect(observed.tags?.env).toEqual("test");

      // In place: static IP, public IP, NSG, tags.
      const updated = yield* stack.deploy(program({ staticIp: true, tags: { env: "prod" } }));
      expect(updated.nic.networkInterfaceId).toEqual(nic.networkInterfaceId);
      expect(updated.nic.privateIpAddress).toEqual("10.0.1.10");
      const reobserved = yield* getNic(group.resourceGroupName, nic.networkInterfaceName);
      const reconfig = reobserved.properties?.ipConfigurations?.[0]?.properties;
      expect(reconfig?.privateIPAllocationMethod).toEqual("Static");
      expect(reconfig?.publicIPAddress?.id?.toLowerCase()).toEqual(
        updated.ip.publicIpAddressId.toLowerCase(),
      );
      expect(reobserved.properties?.networkSecurityGroup?.id?.toLowerCase()).toEqual(
        updated.nsg.networkSecurityGroupId.toLowerCase(),
      );
      expect(reobserved.tags?.env).toEqual("prod");

      yield* stack.destroy();
      expect(yield* untilGone(getNic(group.resourceGroupName, nic.networkInterfaceName))).toEqual(
        "gone",
      );
    }).pipe(withPublicIps(1), logLevel),
  { tags, timeout: 600_000 },
);

const getGroup = (resourceGroupName: string) =>
  Effect.flatMap(subscriptionId, (subscriptionId) =>
    resources.GetResourceGroup({ subscriptionId, resourceGroupName }),
  );

// A network in a group with a fixed name, all placed by the group's location.
const placed = (props: { group: string; location: string }) =>
  Effect.gen(function* () {
    const group = yield* Azure.Resources.ResourceGroup("Group", {
      name: props.group,
      location: props.location,
    });
    const vnet = yield* Azure.Network.VirtualNetwork("Vnet", {
      resourceGroup: group.resourceGroupName,
      location: props.location,
      addressPrefixes: ["10.0.0.0/16"],
    });
    const subnet = yield* Azure.Network.Subnet("App", {
      resourceGroup: group.resourceGroupName,
      virtualNetwork: vnet.virtualNetworkName,
      addressPrefix: "10.0.1.0/24",
    });
    const nsg = yield* Azure.Network.NetworkSecurityGroup("Nsg", {
      resourceGroup: group.resourceGroupName,
      location: props.location,
    });
    const ip = yield* Azure.Network.PublicIpAddress("VmIp", {
      resourceGroup: group.resourceGroupName,
      location: props.location,
    });
    const nic = yield* Azure.Network.NetworkInterface("Vm", {
      resourceGroup: group.resourceGroupName,
      location: props.location,
      ipConfigurations: [{ subnetId: subnet.subnetId, publicIpAddressId: ip.publicIpAddressId }],
      networkSecurityGroupId: nsg.networkSecurityGroupId,
    });
    return { group, vnet, subnet, nsg, ip, nic };
  });

// #4415: the group's name is an Output while the group is replaced, which
// left its resources planned as in-place updates that Azure rejects.
test.provider(
  "moving a resource group to another location replaces the network in it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const group = `alchemy-${stack.stage}-nic-move`.replace(/[^A-Za-z0-9-]/g, "-");

      const before = yield* stack.deploy(placed({ group, location: "eastus" }));
      expect(before.nic.location).toEqual("eastus");

      const plan = yield* stack.plan(placed({ group, location: "westus2" }));
      expect(
        Object.fromEntries(
          ["Group", "Vnet", "App", "Nsg", "VmIp", "Vm"].map((id) => [
            id,
            plan.resources[id]?.action,
          ]),
        ),
      ).toEqual({
        Group: "replace",
        Vnet: "replace",
        App: "replace",
        Nsg: "replace",
        VmIp: "replace",
        Vm: "replace",
      });

      const after = yield* stack.deploy(placed({ group, location: "westus2" }));
      expect(after.group.resourceGroupName).toEqual(group);
      expect((yield* getGroup(group)).location).toEqual("westus2");
      const nic = yield* getNic(group, after.nic.networkInterfaceName);
      expect(nic.location).toEqual("westus2");
      expect(nic.properties?.provisioningState).toEqual("Succeeded");
      const config = nic.properties?.ipConfigurations?.[0]?.properties;
      expect(config?.subnet?.id?.toLowerCase()).toEqual(after.subnet.subnetId.toLowerCase());
      expect(config?.publicIPAddress?.id?.toLowerCase()).toEqual(
        after.ip.publicIpAddressId.toLowerCase(),
      );
      expect(nic.properties?.networkSecurityGroup?.id?.toLowerCase()).toEqual(
        after.nsg.networkSecurityGroupId.toLowerCase(),
      );

      // Converged: nothing left to change.
      const settled = yield* stack.plan(placed({ group, location: "westus2" }));
      for (const id of ["Group", "Vnet", "App", "Nsg", "VmIp", "Vm"]) {
        expect({ [id]: settled.resources[id]?.action }).toEqual({ [id]: "noop" });
      }

      yield* stack.destroy();
      expect(yield* untilGone(getGroup(group))).toEqual("gone");
    }).pipe(withPublicIps(1), logLevel),
  { tags, timeout: 900_000 },
);
