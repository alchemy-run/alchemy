import * as ec2 from "@distilled.cloud/aws/ec2";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import {
  isDeleted,
  VIRTUAL_EDGE_UNAVAILABLE,
  waitUntilGone,
  waitUntilReady,
} from "../internal/VirtualEdgeNetwork.ts";
import type { Providers } from "../Providers.ts";

export interface VirtualEdgeNetworkGatewayAllowedAdvertisementProps {
  /**
   * The virtual edge network gateway that may advertise the CIDR block.
   */
  virtualEdgeNetworkGatewayId: string;

  /**
   * The IPAM pool that manages the CIDR block. Requires `ipv4CidrBlock` or
   * `ipv6CidrBlock`.
   */
  ipamPoolId?: string;

  /**
   * The IPv4 CIDR block to allow, from a CIDR provisioned to `ipamPoolId`.
   * Its prefix must be /24 or shorter.
   */
  ipv4CidrBlock?: string;

  /**
   * The IPv6 CIDR block to allow, from a CIDR provisioned to `ipamPoolId`.
   * Its prefix must be /48 or shorter.
   */
  ipv6CidrBlock?: string;

  /**
   * Have Amazon allocate an IPv4 CIDR block of this size, between 28 and 30,
   * instead of bringing one from an IPAM pool. Can't be combined with
   * `ipamPoolId` or a CIDR block, and only supports the `internet` type.
   */
  ipv4NetmaskLength?: number;

  /**
   * Have Amazon allocate an IPv6 CIDR block of this size, between 52 and 64,
   * instead of bringing one from an IPAM pool. Can't be combined with
   * `ipamPoolId` or a CIDR block, and only supports the `internet` type.
   */
  ipv6NetmaskLength?: number;

  /**
   * Where the CIDR block can be advertised. `internet` includes
   * `aws-global-network`, so set one or the other.
   * @default ["internet"]
   */
  types?: Array<"internet" | "aws-global-network">;
}

export interface VirtualEdgeNetworkGatewayAllowedAdvertisement extends Resource<
  "AWS.EC2.VirtualEdgeNetworkGatewayAllowedAdvertisement",
  VirtualEdgeNetworkGatewayAllowedAdvertisementProps,
  {
    /**
     * The virtual edge network gateway that may advertise the CIDR block.
     */
    virtualEdgeNetworkGatewayId: string;

    /**
     * The IPAM pool that manages the CIDR block.
     */
    ipamPoolId: string | undefined;

    /**
     * The IPv4 CIDR block the gateway may advertise: the one you passed, or
     * the one Amazon allocated for `ipv4NetmaskLength`.
     */
    ipv4CidrBlock: string | undefined;

    /**
     * The IPv6 CIDR block the gateway may advertise: the one you passed, or
     * the one Amazon allocated for `ipv6NetmaskLength`.
     */
    ipv6CidrBlock: string | undefined;

    /**
     * Where the CIDR block can be advertised.
     */
    types: ec2.VirtualEdgeNetworkGatewayAllowedAdvertisementType[];

    /**
     * The ID of the AWS account that owns the allowed advertisement.
     */
    ownerId: string | undefined;

    /**
     * The state of the allowed advertisement.
     */
    state: ec2.VirtualEdgeNetworkGatewayAllowedAdvertisementState | undefined;
  },
  never,
  Providers
> {}

/**
 * Allows a {@link VirtualEdgeNetworkGateway} to advertise a CIDR block, and
 * says where: to the internet, or only across the AWS global network. A
 * route's `reachabilityScopes` and the routes a
 * {@link VirtualEdgeNetworkRouteServerPeer} learns over BGP are only
 * announced when an allowed advertisement covers them.
 *
 * The CIDR block comes either from an IPAM pool you provisioned (bring your
 * own IP), or from Amazon when you ask for a netmask length. An allowed
 * advertisement can't be changed in place: any change deletes it and creates
 * a new one, and a new Amazon-allocated block is a different block.
 *
 * ### Advertising your own address space
 * **Example:** Allow a CIDR block from an IPAM pool
 * ```typescript
 * yield* AWS.EC2.VirtualEdgeNetworkGatewayAllowedAdvertisement("PublicPrefix", {
 *   virtualEdgeNetworkGatewayId: gateway.virtualEdgeNetworkGatewayId,
 *   ipamPoolId: "ipam-pool-0123456789abcdef0",
 *   ipv4CidrBlock: "203.0.113.0/24",
 * });
 * ```
 *
 * **Example:** Keep a prefix on the AWS global network
 * ```typescript
 * yield* AWS.EC2.VirtualEdgeNetworkGatewayAllowedAdvertisement("BackbonePrefix", {
 *   virtualEdgeNetworkGatewayId: gateway.virtualEdgeNetworkGatewayId,
 *   ipamPoolId: "ipam-pool-0123456789abcdef0",
 *   ipv6CidrBlock: "2001:db8:1234::/48",
 *   types: ["aws-global-network"],
 * });
 * ```
 *
 * ### Using Amazon-provided addresses
 * **Example:** Have Amazon allocate a /28
 * ```typescript
 * const advertisement = yield* AWS.EC2.VirtualEdgeNetworkGatewayAllowedAdvertisement(
 *   "AmazonPrefix",
 *   {
 *     virtualEdgeNetworkGatewayId: gateway.virtualEdgeNetworkGatewayId,
 *     ipv4NetmaskLength: 28,
 *   },
 * );
 *
 * yield* AWS.EC2.VirtualEdgeNetworkGatewayRoute("AmazonPrefixRoute", {
 *   virtualEdgeNetworkGatewayRouteTableId: routeTable.virtualEdgeNetworkGatewayRouteTableId,
 *   ipv4DestinationCidrBlock: advertisement.ipv4CidrBlock,
 *   targetType: "subnet",
 *   targets: [{ secondarySubnetId: "ss-0123456789abcdef0", ipv4Address: "10.0.0.10" }],
 *   reachabilityScopes: ["internet"],
 * });
 * ```
 * The allocated block is the resource's `ipv4CidrBlock` output.
 *
 * @resource
 */
export const VirtualEdgeNetworkGatewayAllowedAdvertisement =
  Resource<VirtualEdgeNetworkGatewayAllowedAdvertisement>(
    "AWS.EC2.VirtualEdgeNetworkGatewayAllowedAdvertisement",
  );

type CidrBlock = Pick<
  VirtualEdgeNetworkGatewayAllowedAdvertisementProps,
  "ipv4CidrBlock" | "ipv6CidrBlock"
>;

const toAttributes = (advertisement: ec2.VirtualEdgeNetworkGatewayAllowedAdvertisement) => ({
  virtualEdgeNetworkGatewayId: advertisement.VirtualEdgeNetworkGatewayId!,
  ipamPoolId: advertisement.IpamPoolId,
  ipv4CidrBlock: advertisement.Ipv4CidrBlock,
  ipv6CidrBlock: advertisement.Ipv6CidrBlock,
  types: advertisement.Types ?? [],
  ownerId: advertisement.OwnerId,
  state: advertisement.State,
});

/**
 * The allowed advertisement for a CIDR block on a gateway, or `undefined`
 * once it is gone. An allowed advertisement has no id: it is identified by
 * its gateway and CIDR block.
 */
const findAdvertisement = (gatewayId: string, cidr: CidrBlock) =>
  ec2.describeVirtualEdgeNetworkGatewayAllowedAdvertisements
    .items({
      Filters: [
        { Name: "virtual-edge-network-gateway-id", Values: [gatewayId] },
        cidr.ipv6CidrBlock !== undefined
          ? { Name: "ipv6-cidr-block", Values: [cidr.ipv6CidrBlock] }
          : { Name: "ipv4-cidr-block", Values: [cidr.ipv4CidrBlock ?? ""] },
      ],
    })
    .pipe(
      Stream.filter((advertisement) => advertisement.State !== "delete-complete"),
      Stream.runHead,
      Effect.map(Option.getOrUndefined),
    );

const describe = (gatewayId: string, cidr: CidrBlock) =>
  `allowed advertisement ${cidr.ipv4CidrBlock ?? cidr.ipv6CidrBlock} on ${gatewayId}`;

export const VirtualEdgeNetworkGatewayAllowedAdvertisementProvider = () =>
  Provider.effect(
    VirtualEdgeNetworkGatewayAllowedAdvertisement,
    Effect.gen(function* () {
      return {
        stables: ["ipv4CidrBlock", "ipv6CidrBlock", "ownerId"],

        list: () =>
          ec2.describeVirtualEdgeNetworkGatewayAllowedAdvertisements.items({}).pipe(
            Stream.filter(
              (advertisement) =>
                advertisement.VirtualEdgeNetworkGatewayId !== undefined &&
                !isDeleted(advertisement.State),
            ),
            Stream.map(toAttributes),
            Stream.runCollect,
            Effect.map((chunk) => Array.from(chunk)),
            Effect.catchTag(VIRTUAL_EDGE_UNAVAILABLE, () => Effect.succeed([])),
          ),

        diff: Effect.fn(function* ({ news, olds }) {
          if (!isResolved(news)) return;
          const typesOf = (types: ReadonlyArray<string> | undefined) =>
            [...(types ?? ["internet"])].sort().join(",");
          if (
            olds.virtualEdgeNetworkGatewayId !== news.virtualEdgeNetworkGatewayId ||
            olds.ipamPoolId !== news.ipamPoolId ||
            olds.ipv4CidrBlock !== news.ipv4CidrBlock ||
            olds.ipv6CidrBlock !== news.ipv6CidrBlock ||
            olds.ipv4NetmaskLength !== news.ipv4NetmaskLength ||
            olds.ipv6NetmaskLength !== news.ipv6NetmaskLength ||
            typesOf(olds.types) !== typesOf(news.types)
          ) {
            // Nothing can be modified in place, and a change of `types`
            // keeps the same CIDR block, which can only be allowed once.
            return { action: "replace", deleteFirst: true } as const;
          }
        }),

        read: Effect.fn(function* ({ olds, output }) {
          const gatewayId =
            output?.virtualEdgeNetworkGatewayId ?? olds?.virtualEdgeNetworkGatewayId;
          const cidr = output ?? olds;
          if (
            gatewayId === undefined ||
            (cidr?.ipv4CidrBlock === undefined && cidr?.ipv6CidrBlock === undefined)
          ) {
            return undefined;
          }
          const advertisement = yield* findAdvertisement(gatewayId, cidr);
          if (advertisement === undefined || isDeleted(advertisement.State)) return undefined;
          return toAttributes(advertisement);
        }),

        reconcile: Effect.fn(function* ({ news, output, session }) {
          const gatewayId = news.virtualEdgeNetworkGatewayId;

          // Observe — by the CIDR block: the one passed in, or the one Amazon
          // allocated on an earlier run (only known from `output`).
          const cidr: CidrBlock =
            news.ipv4CidrBlock !== undefined || news.ipv6CidrBlock !== undefined
              ? news
              : { ipv4CidrBlock: output?.ipv4CidrBlock, ipv6CidrBlock: output?.ipv6CidrBlock };
          let advertisement =
            cidr.ipv4CidrBlock !== undefined || cidr.ipv6CidrBlock !== undefined
              ? yield* findAdvertisement(gatewayId, cidr)
              : undefined;
          if (advertisement !== undefined && isDeleted(advertisement.State)) {
            advertisement = undefined;
          }

          // Ensure — create the allowed advertisement when it is missing.
          if (advertisement === undefined) {
            const created = yield* ec2.createVirtualEdgeNetworkGatewayAllowedAdvertisement({
              VirtualEdgeNetworkGatewayId: gatewayId,
              IpamPoolId: news.ipamPoolId,
              Ipv4CidrBlock: news.ipv4CidrBlock,
              Ipv6CidrBlock: news.ipv6CidrBlock,
              Ipv4NetmaskLength: news.ipv4NetmaskLength,
              Ipv6NetmaskLength: news.ipv6NetmaskLength,
              Types: news.types,
            });
            advertisement = created.VirtualEdgeNetworkGatewayAllowedAdvertisement!;
            yield* session.note(
              `Virtual edge network gateway allowed advertisement created: ${advertisement.Ipv4CidrBlock ?? advertisement.Ipv6CidrBlock}`,
            );
          }

          // There is nothing to sync: every property is fixed at creation and
          // `diff` replaces on a change.
          const allocated = {
            ipv4CidrBlock: advertisement.Ipv4CidrBlock,
            ipv6CidrBlock: advertisement.Ipv6CidrBlock,
          };
          const final = yield* waitUntilReady(
            describe(gatewayId, allocated),
            findAdvertisement(gatewayId, allocated),
          );
          return toAttributes(final);
        }),

        delete: Effect.fn(function* ({ output, session }) {
          const gatewayId = output.virtualEdgeNetworkGatewayId;
          const advertisement = yield* findAdvertisement(gatewayId, output);
          if (advertisement === undefined) return;
          if (!isDeleted(advertisement.State)) {
            yield* session.note(`Deleting ${describe(gatewayId, output)}`);
            yield* ec2.deleteVirtualEdgeNetworkGatewayAllowedAdvertisement({
              VirtualEdgeNetworkGatewayId: gatewayId,
              Ipv4CidrBlock: output.ipv4CidrBlock,
              Ipv6CidrBlock: output.ipv6CidrBlock,
            });
          }
          yield* waitUntilGone(describe(gatewayId, output), findAdvertisement(gatewayId, output));
        }),
      };
    }),
  );
