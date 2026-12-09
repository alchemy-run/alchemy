import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import {
  makeLifecycle,
  type QuadletAttributes,
  type QuadletProps,
  type QuadletSection,
} from "./internal/quadlet.ts";
import type { Providers } from "./Providers.ts";

export interface NetworkProps extends QuadletProps {
  /**
   * Keys of the `[Network]` section, such as `Subnet`, `Gateway`, `Driver`
   * and `Internal`. Changing them replaces the network, because Podman keeps
   * the options of the network that exists.
   */
  network?: QuadletSection;
}

export interface Network extends Resource<
  "Quadlet.Network",
  NetworkProps,
  QuadletAttributes,
  never,
  Providers
> {}

/**
 * A Podman network created by systemd: a `.network` file that Quadlet turns
 * into a `<name>-network.service`. Containers join it with
 * `Network=<name>.network`, which also orders them after it.
 *
 * Quadlet creates the network with `--ignore`, so a change to its options
 * cannot be applied in place: the network is replaced, and it can only be
 * removed once no container uses it.
 *
 * ### Creating a network
 * **Example:** A network with a subnet
 * ```typescript
 * const net = yield* Quadlet.Network("Backend", {
 *   name: "backend",
 *   network: { Subnet: "10.89.0.0/24", Gateway: "10.89.0.1" },
 * });
 * const db = yield* Quadlet.Container("Postgres", {
 *   name: "postgres",
 *   image: "docker.io/library/postgres:17",
 *   container: { Network: net.ref },
 * });
 * ```
 *
 * @resource
 * @product Network
 */
export const Network = Resource<Network>("Quadlet.Network");

export const NetworkProvider = () =>
  Provider.effect(
    Network,
    Effect.gen(function* () {
      const lifecycle = yield* makeLifecycle<NetworkProps>({
        kind: "network",
        specOf: (props) => ({
          kind: "network",
          name: props.name,
          body: props.network ?? {},
          unit: props.unit,
          service: props.service,
          install: false,
          scope: props.scope ?? "system",
        }),
        mode: "object",
        running: () => true,
        restartOnChange: false,
        onSectionChange: "replace",
      });

      return Network.Provider.of({
        list: () => Effect.succeed([]),
        stables: ["path", "name", "unitName", "scope", "ref"],
        ...lifecycle,
      });
    }),
  );
