import * as ec2 from "@distilled.cloud/aws/ec2";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { VIRTUAL_EDGE_UNAVAILABLE } from "../internal/VirtualEdgeNetwork.ts";
import type { Providers } from "../Providers.ts";

/**
 * Where a `subnet` route forwards traffic.
 */
export interface VirtualEdgeNetworkGatewayRouteTarget {
  /**
   * The secondary subnet to forward to.
   */
  secondarySubnetId?: string;

  /**
   * The secondary interface to forward to.
   */
  secondaryInterfaceId?: string;

  /**
   * The IPv4 address to forward to.
   */
  ipv4Address?: string;

  /**
   * The IPv6 address to forward to.
   */
  ipv6Address?: string;

  /**
   * The weight of the target. `1` sends traffic to it, `0` stops sending
   * traffic to it.
   * @default 1
   */
  weight?: number;
}

export interface VirtualEdgeNetworkGatewayRouteProps {
  /**
   * The virtual edge network gateway route table to add the route to.
   * Changing it replaces the route.
   */
  virtualEdgeNetworkGatewayRouteTableId: string;

  /**
   * The IPv4 CIDR block the route matches. Set exactly one of
   * `ipv4DestinationCidrBlock` and `ipv6DestinationCidrBlock`, in the route
   * table's address family. Changing it replaces the route.
   * @example "0.0.0.0/0"
   */
  ipv4DestinationCidrBlock?: string;

  /**
   * The IPv6 CIDR block the route matches. Set exactly one of
   * `ipv4DestinationCidrBlock` and `ipv6DestinationCidrBlock`, in the route
   * table's address family. Changing it replaces the route.
   * @example "::/0"
   */
  ipv6DestinationCidrBlock?: string;

  /**
   * Where the gateway forwards matching traffic: `blackhole` drops it,
   * `internet` forwards it to the internet, and `subnet` forwards it to the
   * `targets` in a secondary subnet.
   */
  targetType: "blackhole" | "internet" | "subnet";

  /**
   * The targets of a `subnet` route; at least one is required. Not allowed
   * for `blackhole` and `internet` routes.
   */
  targets?: VirtualEdgeNetworkGatewayRouteTarget[];

  /**
   * Where the route is advertised. Only `subnet` routes take reachability
   * scopes; without one the route isn't advertised.
   */
  reachabilityScopes?: Array<"internet" | "aws-global-network">;

  /**
   * Breaks ties between routes to the same destination: the lowest
   * preference wins. Between 0 and 255.
   * @default 1
   */
  routePreference?: number;
}

export interface VirtualEdgeNetworkGatewayRoute extends Resource<
  "AWS.EC2.VirtualEdgeNetworkGatewayRoute",
  VirtualEdgeNetworkGatewayRouteProps,
  {
    /**
     * The route table that holds the route.
     */
    virtualEdgeNetworkGatewayRouteTableId: string;

    /**
     * The IPv4 CIDR block the route matches.
     */
    ipv4DestinationCidrBlock: string | undefined;

    /**
     * The IPv6 CIDR block the route matches.
     */
    ipv6DestinationCidrBlock: string | undefined;

    /**
     * Where the gateway forwards matching traffic.
     */
    targetType: ec2.VirtualEdgeNetworkGatewayRouteTargetType | undefined;

    /**
     * The targets the route forwards traffic to.
     */
    targets: Array<{
      secondarySubnetId: string | undefined;
      secondaryInterfaceId: string | undefined;
      ipv4Address: string | undefined;
      ipv6Address: string | undefined;
      weight: number | undefined;
    }>;

    /**
     * Where the route is advertised.
     */
    reachabilityScopes: ec2.VirtualEdgeNetworkGatewayRouteReachabilityScope[];

    /**
     * The route's preference; the lowest wins among routes to one destination.
     */
    routePreference: number | undefined;

    /**
     * The maximum transmission unit of the route, in bytes: 1500 for
     * `internet` routes and 8500 for the others.
     */
    mtu: number | undefined;

    /**
     * The ID of the AWS account that owns the route.
     */
    ownerId: string | undefined;
  },
  never,
  Providers
> {}

/**
 * A static route in a {@link VirtualEdgeNetworkGatewayRouteTable}. It tells
 * the gateway where to forward traffic for a destination CIDR block: to the
 * internet, to targets in a secondary subnet, or nowhere.
 *
 * A route is identified by its route table and destination. EC2 has no call
 * to change a route, so a change to its target, reachability or preference is
 * applied by deleting the route and creating it again; expect a brief gap in
 * forwarding for that destination.
 *
 * ### Routing to the internet
 * **Example:** Default route to the internet
 * ```typescript
 * yield* AWS.EC2.VirtualEdgeNetworkGatewayRoute("DefaultRoute", {
 *   virtualEdgeNetworkGatewayRouteTableId: routeTable.virtualEdgeNetworkGatewayRouteTableId,
 *   ipv4DestinationCidrBlock: "0.0.0.0/0",
 *   targetType: "internet",
 * });
 * ```
 *
 * ### Routing to a secondary subnet
 * **Example:** Advertise a prefix served by two appliances
 * ```typescript
 * yield* AWS.EC2.VirtualEdgeNetworkGatewayRoute("ServicePrefix", {
 *   virtualEdgeNetworkGatewayRouteTableId: routeTable.virtualEdgeNetworkGatewayRouteTableId,
 *   ipv4DestinationCidrBlock: "203.0.113.0/24",
 *   targetType: "subnet",
 *   targets: [
 *     { secondarySubnetId: "ss-0123456789abcdef0", ipv4Address: "10.0.0.10" },
 *     { secondarySubnetId: "ss-0123456789abcdef0", ipv4Address: "10.0.0.11" },
 *   ],
 *   reachabilityScopes: ["internet"],
 * });
 * ```
 * Traffic is balanced across the targets. `reachabilityScopes` announces the
 * prefix; the gateway needs a
 * {@link VirtualEdgeNetworkGatewayAllowedAdvertisement} that covers it.
 *
 * **Example:** Drain one target
 * ```typescript
 * yield* AWS.EC2.VirtualEdgeNetworkGatewayRoute("ServicePrefix", {
 *   virtualEdgeNetworkGatewayRouteTableId: routeTable.virtualEdgeNetworkGatewayRouteTableId,
 *   ipv4DestinationCidrBlock: "203.0.113.0/24",
 *   targetType: "subnet",
 *   targets: [
 *     { secondarySubnetId: "ss-0123456789abcdef0", ipv4Address: "10.0.0.10" },
 *     { secondarySubnetId: "ss-0123456789abcdef0", ipv4Address: "10.0.0.11", weight: 0 },
 *   ],
 * });
 * ```
 *
 * ### Dropping traffic
 * **Example:** Blackhole a prefix
 * ```typescript
 * yield* AWS.EC2.VirtualEdgeNetworkGatewayRoute("Blocked", {
 *   virtualEdgeNetworkGatewayRouteTableId: routeTable.virtualEdgeNetworkGatewayRouteTableId,
 *   ipv4DestinationCidrBlock: "198.51.100.0/24",
 *   targetType: "blackhole",
 * });
 * ```
 *
 * @resource
 */
export const VirtualEdgeNetworkGatewayRoute = Resource<VirtualEdgeNetworkGatewayRoute>(
  "AWS.EC2.VirtualEdgeNetworkGatewayRoute",
);

type Destination = Pick<
  VirtualEdgeNetworkGatewayRouteProps,
  "ipv4DestinationCidrBlock" | "ipv6DestinationCidrBlock"
>;

const toAttributes = (route: ec2.VirtualEdgeNetworkGatewayRoute) => ({
  virtualEdgeNetworkGatewayRouteTableId: route.VirtualEdgeNetworkGatewayRouteTableId!,
  ipv4DestinationCidrBlock: route.Ipv4DestinationCidrBlock,
  ipv6DestinationCidrBlock: route.Ipv6DestinationCidrBlock,
  targetType: route.TargetType,
  targets: (route.Targets ?? []).map((target) => ({
    secondarySubnetId: target.SecondarySubnetId,
    secondaryInterfaceId: target.SecondaryInterfaceId,
    ipv4Address: target.Ipv4Address,
    ipv6Address: target.Ipv6Address,
    weight: target.Weight,
  })),
  reachabilityScopes: route.ReachabilityScopes ?? [],
  routePreference: route.RoutePreference,
  mtu: route.Mtu,
  ownerId: route.OwnerId,
});

/** The static route for a destination in a route table, if there is one. */
const findRoute = (routeTableId: string, destination: Destination) =>
  ec2.describeVirtualEdgeNetworkGatewayRoutes
    .items({
      Filters: [
        { Name: "virtual-edge-network-gateway-route-table-id", Values: [routeTableId] },
        destination.ipv6DestinationCidrBlock !== undefined
          ? {
              Name: "ipv6-destination-cidr-block",
              Values: [destination.ipv6DestinationCidrBlock],
            }
          : {
              Name: "ipv4-destination-cidr-block",
              Values: [destination.ipv4DestinationCidrBlock ?? ""],
            },
      ],
    })
    .pipe(Stream.runHead, Effect.map(Option.getOrUndefined));

/** An order-independent key for the parts of a route that can drift. */
const routeKey = (route: {
  targetType?: string;
  targets?: ReadonlyArray<VirtualEdgeNetworkGatewayRouteTarget>;
  reachabilityScopes?: ReadonlyArray<string>;
  routePreference?: number;
}) =>
  JSON.stringify({
    targetType: route.targetType,
    targets: (route.targets ?? [])
      .map((target) =>
        [
          target.secondarySubnetId ?? "",
          target.secondaryInterfaceId ?? "",
          target.ipv4Address ?? "",
          target.ipv6Address ?? "",
          target.weight ?? 1,
        ].join("|"),
      )
      .sort(),
    reachabilityScopes: [...(route.reachabilityScopes ?? [])].sort(),
    routePreference: route.routePreference ?? 1,
  });

export const VirtualEdgeNetworkGatewayRouteProvider = () =>
  Provider.effect(
    VirtualEdgeNetworkGatewayRoute,
    Effect.gen(function* () {
      return {
        list: () =>
          ec2.describeVirtualEdgeNetworkGatewayRoutes.items({}).pipe(
            Stream.filter((route) => route.VirtualEdgeNetworkGatewayRouteTableId !== undefined),
            Stream.map(toAttributes),
            Stream.runCollect,
            Effect.map((chunk) => Array.from(chunk)),
            Effect.catchTag(VIRTUAL_EDGE_UNAVAILABLE, () => Effect.succeed([])),
          ),

        diff: Effect.fn(function* ({ news, olds }) {
          if (!isResolved(news)) return;
          if (
            olds.virtualEdgeNetworkGatewayRouteTableId !==
              news.virtualEdgeNetworkGatewayRouteTableId ||
            olds.ipv4DestinationCidrBlock !== news.ipv4DestinationCidrBlock ||
            olds.ipv6DestinationCidrBlock !== news.ipv6DestinationCidrBlock
          ) {
            return { action: "replace" } as const;
          }
          // Target, reachability and preference changes are applied in place
          // by `reconcile`.
        }),

        // Routes have no id or tags: the identity is (route table,
        // destination).
        read: Effect.fn(function* ({ olds, output }) {
          const identity = output ?? olds;
          if (identity?.virtualEdgeNetworkGatewayRouteTableId === undefined) return undefined;
          const route = yield* findRoute(identity.virtualEdgeNetworkGatewayRouteTableId, identity);
          return route === undefined ? undefined : toAttributes(route);
        }),

        reconcile: Effect.fn(function* ({ news, session }) {
          const routeTableId = news.virtualEdgeNetworkGatewayRouteTableId;
          const destination =
            news.ipv4DestinationCidrBlock ?? news.ipv6DestinationCidrBlock ?? "unknown";

          // Observe — the route at this destination, whoever put it there.
          const observed = yield* findRoute(routeTableId, news);
          if (observed !== undefined && routeKey(toAttributes(observed)) === routeKey(news)) {
            return toAttributes(observed);
          }

          // Sync — EC2 can't modify a route, so a route that differs from the
          // desired one is removed before the desired one is created.
          if (observed !== undefined) {
            yield* ec2.deleteVirtualEdgeNetworkGatewayRoutes({
              VirtualEdgeNetworkGatewayRouteTableId: routeTableId,
              Ipv4DestinationCidrBlocks:
                news.ipv4DestinationCidrBlock === undefined
                  ? undefined
                  : [news.ipv4DestinationCidrBlock],
              Ipv6DestinationCidrBlocks:
                news.ipv6DestinationCidrBlock === undefined
                  ? undefined
                  : [news.ipv6DestinationCidrBlock],
            });
          }

          // Ensure — create the route.
          const created = yield* ec2.createVirtualEdgeNetworkGatewayRoutes({
            VirtualEdgeNetworkGatewayRouteTableId: routeTableId,
            Routes: [
              {
                Ipv4DestinationCidrBlock: news.ipv4DestinationCidrBlock,
                Ipv6DestinationCidrBlock: news.ipv6DestinationCidrBlock,
                TargetType: news.targetType,
                Targets: news.targets?.map((target) => ({
                  SecondarySubnetId: target.secondarySubnetId,
                  SecondaryInterfaceId: target.secondaryInterfaceId,
                  Ipv4Address: target.ipv4Address,
                  Ipv6Address: target.ipv6Address,
                  Weight: target.weight,
                })),
                ReachabilityScopes: news.reachabilityScopes,
                RoutePreference: news.routePreference,
              },
            ],
          });
          yield* session.note(
            `Virtual edge network gateway route ${observed === undefined ? "created" : "replaced"}: ${destination}`,
          );

          const final =
            (yield* findRoute(routeTableId, news)) ?? created.VirtualEdgeNetworkGatewayRoutes?.[0];
          return toAttributes({
            VirtualEdgeNetworkGatewayRouteTableId: routeTableId,
            Ipv4DestinationCidrBlock: news.ipv4DestinationCidrBlock,
            Ipv6DestinationCidrBlock: news.ipv6DestinationCidrBlock,
            ...final,
          });
        }),

        delete: Effect.fn(function* ({ output, session }) {
          const routeTableId = output.virtualEdgeNetworkGatewayRouteTableId;
          // A route goes with its route table, so observe before deleting.
          const route = yield* findRoute(routeTableId, output);
          if (route === undefined) return;
          yield* session.note(
            `Deleting virtual edge network gateway route: ${output.ipv4DestinationCidrBlock ?? output.ipv6DestinationCidrBlock}`,
          );
          yield* ec2.deleteVirtualEdgeNetworkGatewayRoutes({
            VirtualEdgeNetworkGatewayRouteTableId: routeTableId,
            Ipv4DestinationCidrBlocks:
              output.ipv4DestinationCidrBlock === undefined
                ? undefined
                : [output.ipv4DestinationCidrBlock],
            Ipv6DestinationCidrBlocks:
              output.ipv6DestinationCidrBlock === undefined
                ? undefined
                : [output.ipv6DestinationCidrBlock],
          });
        }),
      };
    }),
  );
