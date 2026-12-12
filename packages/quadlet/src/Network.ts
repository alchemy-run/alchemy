import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import {
  makeLifecycle,
  QuadletPropsError,
  type FileSpec,
  type QuadletAttributes,
  type QuadletLookup,
  type QuadletProps,
  type QuadletSection,
} from "./internal/quadlet.ts";
import {
  mergeSections,
  renderNetwork,
  subnetProblem,
  type TypedNetworkProps,
} from "./internal/typed.ts";
import type { Providers } from "./Providers.ts";

export interface NetworkProps extends QuadletProps, TypedNetworkProps {
  /**
   * Further keys of the `[Network]` section, for anything the typed props do
   * not cover. A key set here replaces the typed one of the same name, whole.
   * Changing any of them, or any typed prop, replaces the network, because
   * Podman keeps the options of the network that exists.
   */
  network?: QuadletSection;
}

export interface Network extends Resource<
  "Quadlet.Network",
  NetworkProps,
  QuadletAttributes,
  never,
  Providers,
  QuadletLookup
> {}

/**
 * A Podman network created by systemd: a `.network` file that Quadlet turns
 * into a `<name>-network.service`. Containers join it with
 * `Network=<name>.network`, which also orders them after it.
 *
 * Quadlet creates the network with `--ignore`, so a change to any of its
 * options, a label included, cannot be applied in place: the network is
 * replaced, and it can only be removed once no container uses it.
 *
 * ### Creating a network
 * **Example:** A network with a subnet
 * ```typescript
 * const net = yield* Quadlet.Network("Backend", {
 *   name: "backend",
 *   subnets: [{ subnet: "10.89.0.0/24", gateway: "10.89.0.1" }],
 * });
 * const db = yield* Quadlet.Container("Postgres", {
 *   name: "postgres",
 *   image: "docker.io/library/postgres:17",
 *   networks: [net],
 * });
 * ```
 *
 * **Example:** An internal dual-stack network with its own DNS
 * ```typescript
 * const net = yield* Quadlet.Network("Private", {
 *   internal: true,
 *   ipv6: true,
 *   subnets: [{ subnet: "10.89.1.0/24" }, { subnet: "fd00:89::/64" }],
 *   dns: ["10.89.1.2"],
 *   labels: { tier: "private" },
 * });
 * ```
 *
 * Podman pairs repeated `Subnet=`, `Gateway=` and `IPRange=` lines by
 * position, so set `gateway` (and `ipRange`) on every subnet or on none.
 *
 * @resource
 * @product Network
 */
export const Network = Resource<Network>("Quadlet.Network");

const specOf = (props: NetworkProps, name: string): FileSpec => ({
  kind: "network",
  name,
  body: mergeSections(renderNetwork(props), props.network),
  unit: props.unit,
  service: props.service,
  install: false,
  scope: props.scope ?? "system",
});

export const NetworkProvider = () =>
  Provider.effect(
    Network,
    Effect.gen(function* () {
      const lifecycle = yield* makeLifecycle<NetworkProps>({
        kind: "network",
        validate: (props, name) => {
          const problem = subnetProblem(props.subnets);
          return problem === undefined
            ? undefined
            : new QuadletPropsError({ resource: name, message: problem });
        },
        specOf,
        mode: "object",
        running: () => true,
        restartOnChange: false,
        onSectionChange: "replace",
      });

      return Network.Provider.of({
        stables: ["path", "name", "unitName", "scope", "ref"],
        ...lifecycle,
      });
    }),
  );
