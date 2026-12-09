import { makeRemoteBinding } from "../remote-bindings/RemoteBindings.ts";

/**
 * A `vpc_network` binding in dev: a private network has nothing to emulate
 * locally, so the dev worker proxies to the real network through the remote
 * binding bridge.
 */
export const remote = (
  binding: string,
  target: { tunnelId?: string | undefined; networkId?: string | undefined },
) =>
  makeRemoteBinding(
    {
      name: binding,
      type: "vpc_network",
      ...(target.tunnelId ? { tunnelId: target.tunnelId } : {}),
      ...(target.networkId ? { networkId: target.networkId } : {}),
    },
    (service) => ({
      name: binding,
      service,
    }),
  );
