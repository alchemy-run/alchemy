import * as Azure from "@alchemy.run/azure";
import { ServerHost } from "alchemy/Runtime/ServerHost";
import * as Effect from "effect/Effect";
import { sourceChangeMarker } from "./marker.ts";

const LOCATION = "eastus";

/**
 * A virtual machine hosting an Effect program whose only change between deploys is the source of an imported module
 * (`marker.ts`). Deployed from {@link ../../VirtualMachine.test.ts}.
 */
export default class SourceChangeVm extends Azure.Compute.VirtualMachine<SourceChangeVm>()(
  "SourceChangeVm",
  Effect.gen(function* () {
    const vnet = yield* Azure.Network.VirtualNetwork("SourceChangeVnet", {
      location: LOCATION,
      addressPrefixes: ["10.0.0.0/16"],
    });
    const subnet = yield* Azure.Network.Subnet("SourceChangeSubnet", {
      virtualNetwork: vnet.virtualNetworkName,
      addressPrefix: "10.0.1.0/24",
    });
    const ip = yield* Azure.Network.PublicIpAddress("SourceChangeIp", {
      location: LOCATION,
      sku: "Standard",
      allocationMethod: "Static",
    });
    const nic = yield* Azure.Network.NetworkInterface("SourceChangeNic", {
      location: LOCATION,
      ipConfigurations: [{ subnetId: subnet.subnetId, publicIpAddressId: ip.publicIpAddressId }],
    });
    return {
      main: import.meta.url,
      location: LOCATION,
      vmSize: "Standard_F1als_v7",
      networkInterfaceIds: [nic.networkInterfaceId],
      adminUsername: "azureuser",
      // Test-only public key (the same one as ../../helpers.ts PUBLIC_KEY_1).
      sshPublicKeys: [
        "ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABAQDENxJhC8/syZZ882HXvsvtHroY2qgTIi0Pbxn3I8ypeeKuerxliUK1Ht9xFcz2phTMNwoHzDcS5hdHT6GiYX+kxhbrrWA/b7D1MoqRu0WlIhB/vocs4WU06nWGQi0UXKWfVyfIHGZKgnw9vTcIutmW8KbQySIzgCYtYMD6a9PLL61O0LJaDcH5XDXEeygGLN9yVWitUJy0RNCZmS4qHB3QYzrXisDD0lzxRleIlp4KDpWvriuI8Chswe5rQ6RAEZXpEXYQfEwXm7jO7yO7ZSACh22am2suq4TRcTKlEFPw0V8ksCNzstQdbGsCStfB396XqmPEvz2IqSzMDljGodF/ alchemy-test-1",
      ],
    };
  }),
  Effect.gen(function* () {
    const host = yield* ServerHost;
    yield* host.run(Effect.log(sourceChangeMarker).pipe(Effect.andThen(Effect.never)));
  }),
) {}
