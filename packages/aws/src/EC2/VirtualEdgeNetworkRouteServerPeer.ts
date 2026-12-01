import * as ec2 from "@distilled.cloud/aws/ec2";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { createInternalTags, createTagsList, hasAlchemyTags } from "alchemy/Tags";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { tagListRecord } from "../internal/Observe.ts";
import {
  isDeleted,
  syncEc2Tags,
  VIRTUAL_EDGE_UNAVAILABLE,
  waitUntilGone,
  waitUntilReady,
} from "../internal/VirtualEdgeNetwork.ts";
import type { Providers } from "../Providers.ts";

export type VirtualEdgeNetworkRouteServerPeerId = string;

/**
 * BGP settings of a route server peer.
 */
export interface VirtualEdgeNetworkRouteServerPeerBgpOptions {
  /**
   * The autonomous system number (ASN) of your side of the BGP session. A
   * private ASN: 64512-65534 or 4200000000-4294967294.
   */
  peerAsn: number;

  /**
   * How the route server detects that the peer is unavailable.
   * @default "bgp-keepalive"
   */
  peerLivenessDetection?: "bgp-keepalive" | "bfd";

  /**
   * Bidirectional Forwarding Detection settings. Only allowed when
   * `peerLivenessDetection` is `bfd`.
   */
  bfdConfiguration?: {
    /**
     * The minimum interval between BFD control packets, in milliseconds.
     * Between 100 and 30000.
     * @default 100
     */
    duration?: number;

    /**
     * How many consecutive BFD control packets may be missed before the peer
     * is considered unavailable. Between 3 and 10.
     * @default 3
     */
    multiplier?: number;
  };
}

export interface VirtualEdgeNetworkRouteServerPeerProps {
  /**
   * The secondary subnet to create the route server peer in.
   */
  secondarySubnetId: string;

  /**
   * The route server endpoint in the secondary subnet to peer with. Each
   * endpoint is an independent BGP speaker, so create one peer per endpoint
   * with the same settings for redundancy.
   */
  routeServerEndpoint?: "endpoint-1" | "endpoint-2";

  /**
   * The autonomous system number (ASN) of the Amazon side of the BGP
   * session. A private ASN: 64512-65534 or 4200000000-4294967294.
   */
  amazonSideAsn: number;

  /**
   * The IPv4 CIDR block of the instance addresses that may open BGP sessions
   * with the endpoint. Set exactly one of `ipv4PeerAddressRange` and
   * `ipv6PeerAddressRange`, matching the secondary subnet's address family.
   * It must lie within the subnet's CIDR block, exclude the reserved
   * addresses, and not overlap another peer's range on the same endpoint.
   */
  ipv4PeerAddressRange?: string;

  /**
   * The IPv6 CIDR block of the instance addresses that may open BGP sessions
   * with the endpoint. Set exactly one of `ipv4PeerAddressRange` and
   * `ipv6PeerAddressRange`, matching the secondary subnet's address family.
   */
  ipv6PeerAddressRange?: string;

  /**
   * BGP settings for the peer.
   */
  bgpOptions: VirtualEdgeNetworkRouteServerPeerBgpOptions;

  /**
   * Tags to assign to the route server peer. Merged with the alchemy
   * ownership tags (`alchemy::stack`, `alchemy::stage`, `alchemy::id`).
   */
  tags?: Record<string, string>;
}

export interface VirtualEdgeNetworkRouteServerPeer extends Resource<
  "AWS.EC2.VirtualEdgeNetworkRouteServerPeer",
  VirtualEdgeNetworkRouteServerPeerProps,
  {
    /**
     * The ID of the route server peer.
     */
    virtualEdgeNetworkRouteServerPeerId: VirtualEdgeNetworkRouteServerPeerId;

    /**
     * The Amazon Resource Name (ARN) of the route server peer.
     */
    virtualEdgeNetworkRouteServerPeerArn: string | undefined;

    /**
     * The secondary subnet the peer is in.
     */
    secondarySubnetId: string;

    /**
     * The route server endpoint the peer connects to.
     */
    routeServerEndpoint: ec2.VirtualEdgeNetworkRouteServerPeerEndpoint | undefined;

    /**
     * The ASN of the Amazon side of the BGP session.
     */
    amazonSideAsn: number | undefined;

    /**
     * The IPv4 CIDR block of the instance addresses that may open BGP
     * sessions with the endpoint.
     */
    ipv4PeerAddressRange: string | undefined;

    /**
     * The IPv6 CIDR block of the instance addresses that may open BGP
     * sessions with the endpoint.
     */
    ipv6PeerAddressRange: string | undefined;

    /**
     * The BGP settings in effect, including the defaults EC2 applied.
     */
    bgpOptions: {
      peerAsn: number | undefined;
      peerLivenessDetection: ec2.VirtualEdgeNetworkRouteServerPeerLivenessDetection | undefined;
      bfdConfiguration:
        | { duration: number | undefined; multiplier: number | undefined }
        | undefined;
    };

    /**
     * The ID of the AWS account that owns the route server peer.
     */
    ownerId: string | undefined;

    /**
     * The Availability Zone of the route server peer.
     */
    availabilityZone: string | undefined;

    /**
     * The ID of the Availability Zone of the route server peer.
     */
    availabilityZoneId: string | undefined;

    /**
     * The state of the route server peer.
     */
    state: ec2.VirtualEdgeNetworkRouteServerPeerState | undefined;

    /**
     * Tags on the route server peer, as observed.
     */
    tags: Record<string, string>;
  },
  never,
  Providers
> {}

/**
 * A route server peer lets instances in a secondary subnet run BGP with the
 * virtual edge network. It authorizes BGP sessions between one of the
 * subnet's two route server endpoints and the instances in a peer address
 * range; the routes those instances advertise join the routing information
 * base of the subnet's {@link VirtualEdgeNetworkGatewayRouteTable}.
 *
 * Each secondary subnet has two route server endpoints, `endpoint-1` and
 * `endpoint-2`, and a peer connects to one of them. With a peer on only one
 * endpoint, sessions to the other never come up and there is no redundancy.
 *
 * A peer can't be changed in place. Only its tags update; any other change
 * deletes the peer and creates a new one, which drops its BGP sessions.
 *
 * ### Peering with a route server
 * **Example:** A redundant pair of peers
 * ```typescript
 * for (const routeServerEndpoint of ["endpoint-1", "endpoint-2"] as const) {
 *   yield* AWS.EC2.VirtualEdgeNetworkRouteServerPeer(`Peer-${routeServerEndpoint}`, {
 *     secondarySubnetId: "ss-0123456789abcdef0",
 *     routeServerEndpoint,
 *     amazonSideAsn: 64512,
 *     ipv4PeerAddressRange: "10.0.0.16/28",
 *     bgpOptions: { peerAsn: 65000 },
 *   });
 * }
 * ```
 * Peers on different endpoints share the same address range and ASNs.
 *
 * ### Detecting failures faster
 * **Example:** Bidirectional Forwarding Detection
 * ```typescript
 * yield* AWS.EC2.VirtualEdgeNetworkRouteServerPeer("Peer", {
 *   secondarySubnetId: "ss-0123456789abcdef0",
 *   routeServerEndpoint: "endpoint-1",
 *   amazonSideAsn: 64512,
 *   ipv4PeerAddressRange: "10.0.0.16/28",
 *   bgpOptions: {
 *     peerAsn: 65000,
 *     peerLivenessDetection: "bfd",
 *     bfdConfiguration: { duration: 300, multiplier: 3 },
 *   },
 * });
 * ```
 *
 * @resource
 */
export const VirtualEdgeNetworkRouteServerPeer = Resource<VirtualEdgeNetworkRouteServerPeer>(
  "AWS.EC2.VirtualEdgeNetworkRouteServerPeer",
);

const toAttributes = (peer: ec2.VirtualEdgeNetworkRouteServerPeer) => ({
  virtualEdgeNetworkRouteServerPeerId: peer.VirtualEdgeNetworkRouteServerPeerId!,
  virtualEdgeNetworkRouteServerPeerArn: peer.VirtualEdgeNetworkRouteServerPeerArn,
  secondarySubnetId: peer.SecondarySubnetId!,
  routeServerEndpoint: peer.RouteServerEndpoint,
  amazonSideAsn: peer.AmazonSideAsn,
  ipv4PeerAddressRange: peer.Ipv4PeerAddressRange,
  ipv6PeerAddressRange: peer.Ipv6PeerAddressRange,
  bgpOptions: {
    peerAsn: peer.BgpOptions?.PeerAsn,
    peerLivenessDetection: peer.BgpOptions?.PeerLivenessDetection,
    bfdConfiguration: peer.BgpOptions?.BfdConfiguration
      ? {
          duration: peer.BgpOptions.BfdConfiguration.Duration,
          multiplier: peer.BgpOptions.BfdConfiguration.Multiplier,
        }
      : undefined,
  },
  ownerId: peer.OwnerId,
  availabilityZone: peer.AvailabilityZone,
  availabilityZoneId: peer.AvailabilityZoneId,
  state: peer.State,
  tags: tagListRecord(peer.Tags),
});

/**
 * The route server peer with this id, or `undefined` once it is gone.
 * Observed through a filter so a missing id is an empty page, not an error.
 */
const findPeer = (peerId: string) =>
  ec2.describeVirtualEdgeNetworkRouteServerPeers
    .items({
      Filters: [{ Name: "virtual-edge-network-route-server-peer-id", Values: [peerId] }],
    })
    .pipe(
      Stream.filter((peer) => peer.State !== "delete-complete"),
      Stream.runHead,
      Effect.map(Option.getOrUndefined),
    );

/** The creation-time settings of a peer, for comparing old and new props. */
const settingsKey = (props: VirtualEdgeNetworkRouteServerPeerProps) =>
  JSON.stringify([
    props.secondarySubnetId,
    props.routeServerEndpoint,
    props.amazonSideAsn,
    props.ipv4PeerAddressRange,
    props.ipv6PeerAddressRange,
    props.bgpOptions.peerAsn,
    props.bgpOptions.peerLivenessDetection ?? "bgp-keepalive",
    props.bgpOptions.bfdConfiguration?.duration,
    props.bgpOptions.bfdConfiguration?.multiplier,
  ]);

export const VirtualEdgeNetworkRouteServerPeerProvider = () =>
  Provider.effect(
    VirtualEdgeNetworkRouteServerPeer,
    Effect.gen(function* () {
      return {
        stables: [
          "virtualEdgeNetworkRouteServerPeerId",
          "virtualEdgeNetworkRouteServerPeerArn",
          "ownerId",
        ],

        list: () =>
          ec2.describeVirtualEdgeNetworkRouteServerPeers.items({}).pipe(
            Stream.filter(
              (peer) =>
                peer.VirtualEdgeNetworkRouteServerPeerId !== undefined &&
                peer.SecondarySubnetId !== undefined &&
                !isDeleted(peer.State),
            ),
            Stream.map(toAttributes),
            Stream.runCollect,
            Effect.map((chunk) => Array.from(chunk)),
            Effect.catchTag(VIRTUAL_EDGE_UNAVAILABLE, () => Effect.succeed([])),
          ),

        diff: Effect.fn(function* ({ news, olds }) {
          if (!isResolved(news)) return;
          if (settingsKey(olds) !== settingsKey(news)) {
            // Delete first: a peer's address range can't overlap another
            // peer's on the same endpoint, so the replacement can't be
            // created beside the peer it replaces.
            return { action: "replace", deleteFirst: true } as const;
          }
        }),

        read: Effect.fn(function* ({ id, output }) {
          if (!output?.virtualEdgeNetworkRouteServerPeerId) return undefined;
          const peer = yield* findPeer(output.virtualEdgeNetworkRouteServerPeerId);
          if (peer === undefined || isDeleted(peer.State)) return undefined;
          const attrs = toAttributes(peer);
          return (yield* hasAlchemyTags(id, attrs.tags)) ? attrs : Unowned(attrs);
        }),

        reconcile: Effect.fn(function* ({ id, news, output, session }) {
          const desiredTags = { ...news.tags, ...(yield* createInternalTags(id)) };

          // Observe — the cached id, when the peer behind it still exists.
          let peer = output?.virtualEdgeNetworkRouteServerPeerId
            ? yield* findPeer(output.virtualEdgeNetworkRouteServerPeerId)
            : undefined;
          if (peer !== undefined && isDeleted(peer.State)) peer = undefined;

          // Ensure — create the peer when it is missing.
          if (peer === undefined) {
            const created = yield* ec2.createVirtualEdgeNetworkRouteServerPeer({
              SecondarySubnetId: news.secondarySubnetId,
              RouteServerEndpoint: news.routeServerEndpoint,
              AmazonSideAsn: news.amazonSideAsn,
              Ipv4PeerAddressRange: news.ipv4PeerAddressRange,
              Ipv6PeerAddressRange: news.ipv6PeerAddressRange,
              BgpOptions: {
                PeerAsn: news.bgpOptions.peerAsn,
                PeerLivenessDetection: news.bgpOptions.peerLivenessDetection,
                BfdConfiguration:
                  news.bgpOptions.bfdConfiguration === undefined
                    ? undefined
                    : {
                        Duration: news.bgpOptions.bfdConfiguration.duration,
                        Multiplier: news.bgpOptions.bfdConfiguration.multiplier,
                      },
              },
              TagSpecifications: [
                {
                  ResourceType: "virtual-edge-network-route-server-peer",
                  Tags: createTagsList(desiredTags),
                },
              ],
            });
            const createdId =
              created.VirtualEdgeNetworkRouteServerPeer!.VirtualEdgeNetworkRouteServerPeerId!;
            yield* session.note(`Virtual edge network route server peer created: ${createdId}`);
            peer = yield* waitUntilReady(
              `virtual edge network route server peer ${createdId}`,
              findPeer(createdId),
            );
          }

          const peerId = peer.VirtualEdgeNetworkRouteServerPeerId!;

          // Sync tags — observed cloud tags against desired. The BGP settings
          // have no update call; `diff` replaces.
          yield* syncEc2Tags(peerId, tagListRecord(peer.Tags), desiredTags);

          const final = yield* waitUntilReady(
            `virtual edge network route server peer ${peerId}`,
            findPeer(peerId),
          );
          return toAttributes(final);
        }),

        delete: Effect.fn(function* ({ output, session }) {
          const peerId = output.virtualEdgeNetworkRouteServerPeerId;
          const peer = yield* findPeer(peerId);
          if (peer === undefined) return;
          if (!isDeleted(peer.State)) {
            yield* session.note(`Deleting virtual edge network route server peer: ${peerId}`);
            yield* ec2.deleteVirtualEdgeNetworkRouteServerPeer({
              VirtualEdgeNetworkRouteServerPeerId: peerId,
            });
          }
          yield* waitUntilGone(
            `virtual edge network route server peer ${peerId}`,
            findPeer(peerId),
          );
        }),
      };
    }),
  );
