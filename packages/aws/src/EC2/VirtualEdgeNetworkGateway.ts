import * as ec2 from "@distilled.cloud/aws/ec2";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { createInternalTags, createTagsList, hasAlchemyTags } from "alchemy/Tags";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { nameTagFilter, single } from "../internal/Lookup.ts";
import { tagListRecord } from "../internal/Observe.ts";
import {
  isDeleted,
  syncEc2Tags,
  VIRTUAL_EDGE_UNAVAILABLE,
  waitUntilGone,
  waitUntilReady,
} from "../internal/VirtualEdgeNetwork.ts";
import type { Providers } from "../Providers.ts";

export type VirtualEdgeNetworkGatewayId = string;

export interface VirtualEdgeNetworkGatewayProps {
  /**
   * The secondary network to create the gateway in. Its network type must be
   * `virtual-edge`; the gateway lands in the secondary network's
   * Availability Zone. Changing it replaces the gateway.
   */
  secondaryNetworkId: string;

  /**
   * Tags to assign to the gateway. Merged with the alchemy ownership tags
   * (`alchemy::stack`, `alchemy::stage`, `alchemy::id`).
   */
  tags?: Record<string, string>;
}

export interface VirtualEdgeNetworkGateway extends Resource<
  "AWS.EC2.VirtualEdgeNetworkGateway",
  VirtualEdgeNetworkGatewayProps,
  {
    /**
     * The ID of the virtual edge network gateway.
     */
    virtualEdgeNetworkGatewayId: VirtualEdgeNetworkGatewayId;

    /**
     * The Amazon Resource Name (ARN) of the gateway.
     */
    virtualEdgeNetworkGatewayArn: string | undefined;

    /**
     * The secondary network that contains the gateway.
     */
    secondaryNetworkId: string;

    /**
     * The ID of the AWS account that owns the gateway.
     */
    ownerId: string | undefined;

    /**
     * The Availability Zone of the gateway.
     */
    availabilityZone: string | undefined;

    /**
     * The ID of the Availability Zone of the gateway.
     */
    availabilityZoneId: string | undefined;

    /**
     * The state of the gateway.
     */
    state: ec2.VirtualEdgeNetworkGatewayState | undefined;

    /**
     * Tags on the gateway, as observed.
     */
    tags: Record<string, string>;
  },
  never,
  Providers,
  VirtualEdgeNetworkGatewayLookup
> {}

/**
 * Props for {@link VirtualEdgeNetworkGateway.lookup}: find a gateway this
 * stack doesn't manage, in the ambient account and region.
 */
export type VirtualEdgeNetworkGatewayLookup =
  | {
      /** The gateway's id. */
      virtualEdgeNetworkGatewayId: string;
    }
  | {
      /** The value of its `Name` tag; fails when several match. */
      name: string;
    }
  | {
      /** The secondary network whose gateway to find. */
      secondaryNetworkId: string;
    };

/**
 * A virtual edge network gateway is the routing boundary of a virtual edge
 * network: the path that instances at an AWS edge location use to reach the
 * internet and the AWS global network. It lives in a `virtual-edge` secondary
 * network and takes that network's Availability Zone.
 *
 * The gateway owns only its placement and tags. Routing is supplied by
 * {@link VirtualEdgeNetworkGatewayRouteTable},
 * {@link VirtualEdgeNetworkGatewayRoute},
 * {@link VirtualEdgeNetworkGatewayRouteTableAssociation} and
 * {@link VirtualEdgeNetworkRouteServerPeer}; the address space it may
 * announce by {@link VirtualEdgeNetworkGatewayAllowedAdvertisement}.
 *
 * Virtual edge networks are part of Amazon EC2 at the edge, a gated preview
 * offered at select edge locations. In an account or Region without access,
 * EC2 rejects every call with `UnsupportedOperation` or `InvalidAction`.
 *
 * ### Creating a Gateway
 * **Example:** Gateway in a virtual edge network
 * ```typescript
 * const gateway = yield* AWS.EC2.VirtualEdgeNetworkGateway("EdgeGateway", {
 *   secondaryNetworkId: "sn-0123456789abcdef0",
 * });
 * ```
 *
 * **Example:** Gateway with tags
 * ```typescript
 * const gateway = yield* AWS.EC2.VirtualEdgeNetworkGateway("EdgeGateway", {
 *   secondaryNetworkId: "sn-0123456789abcdef0",
 *   tags: { Name: "edge-gateway", Site: "dublin" },
 * });
 * ```
 * Tags update in place. Changing `secondaryNetworkId` replaces the gateway.
 *
 * ### Routing traffic to the internet
 * **Example:** Gateway, route table, default route and subnet association
 * ```typescript
 * const gateway = yield* AWS.EC2.VirtualEdgeNetworkGateway("EdgeGateway", {
 *   secondaryNetworkId: "sn-0123456789abcdef0",
 * });
 *
 * const routeTable = yield* AWS.EC2.VirtualEdgeNetworkGatewayRouteTable("EdgeRoutes", {
 *   virtualEdgeNetworkGatewayId: gateway.virtualEdgeNetworkGatewayId,
 *   addressType: "ipv4",
 * });
 *
 * yield* AWS.EC2.VirtualEdgeNetworkGatewayRoute("DefaultRoute", {
 *   virtualEdgeNetworkGatewayRouteTableId: routeTable.virtualEdgeNetworkGatewayRouteTableId,
 *   ipv4DestinationCidrBlock: "0.0.0.0/0",
 *   targetType: "internet",
 * });
 *
 * yield* AWS.EC2.VirtualEdgeNetworkGatewayRouteTableAssociation("EdgeSubnetRoutes", {
 *   virtualEdgeNetworkGatewayRouteTableId: routeTable.virtualEdgeNetworkGatewayRouteTableId,
 *   secondarySubnetId: "ss-0123456789abcdef0",
 * });
 * ```
 *
 * ### Looking up an existing gateway
 * `VirtualEdgeNetworkGateway.lookup` references a gateway Alchemy doesn't
 * manage, found by its id, its `Name` tag, or the secondary network it is in.
 * It is read during plan/deploy and never created, updated or deleted.
 *
 * **Example:** Add a route table to an existing gateway
 * ```typescript
 * const gateway = AWS.EC2.VirtualEdgeNetworkGateway.lookup({
 *   secondaryNetworkId: "sn-0123456789abcdef0",
 * });
 *
 * yield* AWS.EC2.VirtualEdgeNetworkGatewayRouteTable("EdgeRoutes", {
 *   virtualEdgeNetworkGatewayId: gateway.virtualEdgeNetworkGatewayId,
 *   addressType: "ipv6",
 * });
 * ```
 *
 * @resource
 */
export const VirtualEdgeNetworkGateway = Resource<VirtualEdgeNetworkGateway>(
  "AWS.EC2.VirtualEdgeNetworkGateway",
);

const toAttributes = (gateway: ec2.VirtualEdgeNetworkGateway) => ({
  virtualEdgeNetworkGatewayId: gateway.VirtualEdgeNetworkGatewayId!,
  virtualEdgeNetworkGatewayArn: gateway.VirtualEdgeNetworkGatewayArn,
  secondaryNetworkId: gateway.SecondaryNetworkId!,
  ownerId: gateway.OwnerId,
  availabilityZone: gateway.AvailabilityZone,
  availabilityZoneId: gateway.AvailabilityZoneId,
  state: gateway.State,
  tags: tagListRecord(gateway.Tags),
});

/**
 * The gateway with this id, or `undefined` once it is gone. Observed through
 * a filter so a missing id is an empty page, not an error.
 */
const findGateway = (virtualEdgeNetworkGatewayId: string) =>
  ec2.describeVirtualEdgeNetworkGateways
    .items({
      Filters: [{ Name: "virtual-edge-network-gateway-id", Values: [virtualEdgeNetworkGatewayId] }],
    })
    .pipe(
      Stream.filter((gateway) => gateway.State !== "delete-complete"),
      Stream.runHead,
      Effect.map(Option.getOrUndefined),
    );

export const VirtualEdgeNetworkGatewayProvider = () =>
  Provider.effect(
    VirtualEdgeNetworkGateway,
    Effect.gen(function* () {
      return {
        stables: ["virtualEdgeNetworkGatewayId", "virtualEdgeNetworkGatewayArn", "ownerId"],

        list: () =>
          ec2.describeVirtualEdgeNetworkGateways.items({}).pipe(
            Stream.filter(
              (gateway) =>
                gateway.VirtualEdgeNetworkGatewayId !== undefined &&
                gateway.SecondaryNetworkId !== undefined &&
                !isDeleted(gateway.State),
            ),
            Stream.map(toAttributes),
            Stream.runCollect,
            Effect.map((chunk) => Array.from(chunk)),
            Effect.catchTag(VIRTUAL_EDGE_UNAVAILABLE, () => Effect.succeed([])),
          ),

        diff: Effect.fn(function* ({ news, olds }) {
          if (!isResolved(news)) return;
          if (olds.secondaryNetworkId !== news.secondaryNetworkId) {
            return { action: "replace" } as const;
          }
        }),

        lookup: Effect.fn(function* (props) {
          const found = yield* ec2.describeVirtualEdgeNetworkGateways
            .items({
              Filters: [
                "virtualEdgeNetworkGatewayId" in props
                  ? {
                      Name: "virtual-edge-network-gateway-id",
                      Values: [props.virtualEdgeNetworkGatewayId],
                    }
                  : "name" in props
                    ? nameTagFilter(props.name)
                    : { Name: "secondary-network-id", Values: [props.secondaryNetworkId] },
              ],
            })
            .pipe(
              Stream.filter((gateway) => !isDeleted(gateway.State)),
              Stream.runCollect,
            );
          const match = yield* single(
            "AWS.EC2.VirtualEdgeNetworkGateway",
            "virtualEdgeNetworkGatewayId" in props
              ? props.virtualEdgeNetworkGatewayId
              : "name" in props
                ? `Name=${props.name}`
                : `secondaryNetworkId=${props.secondaryNetworkId}`,
            Array.from(found),
            (gateway) => gateway.VirtualEdgeNetworkGatewayId,
          );
          if (!match?.VirtualEdgeNetworkGatewayId || !match.SecondaryNetworkId) return undefined;
          return toAttributes(match);
        }),

        read: Effect.fn(function* ({ id, output }) {
          if (!output?.virtualEdgeNetworkGatewayId) return undefined;
          const gateway = yield* findGateway(output.virtualEdgeNetworkGatewayId);
          if (gateway === undefined || isDeleted(gateway.State)) return undefined;
          const attrs = toAttributes(gateway);
          return (yield* hasAlchemyTags(id, attrs.tags)) ? attrs : Unowned(attrs);
        }),

        reconcile: Effect.fn(function* ({ id, news, output, session }) {
          const desiredTags = { ...news.tags, ...(yield* createInternalTags(id)) };

          // Observe — the cached id, when the gateway behind it still exists.
          let gateway = output?.virtualEdgeNetworkGatewayId
            ? yield* findGateway(output.virtualEdgeNetworkGatewayId)
            : undefined;
          if (gateway !== undefined && isDeleted(gateway.State)) gateway = undefined;

          // Ensure — create the gateway when it is missing.
          if (gateway === undefined) {
            const created = yield* ec2.createVirtualEdgeNetworkGateway({
              SecondaryNetworkId: news.secondaryNetworkId,
              TagSpecifications: [
                {
                  ResourceType: "virtual-edge-network-gateway",
                  Tags: createTagsList(desiredTags),
                },
              ],
            });
            const createdId = created.VirtualEdgeNetworkGateway!.VirtualEdgeNetworkGatewayId!;
            yield* session.note(`Virtual edge network gateway created: ${createdId}`);
            gateway = yield* waitUntilReady(
              `virtual edge network gateway ${createdId}`,
              findGateway(createdId),
            );
          }

          const gatewayId = gateway.VirtualEdgeNetworkGatewayId!;

          // Sync tags — observed cloud tags against desired.
          yield* syncEc2Tags(gatewayId, tagListRecord(gateway.Tags), desiredTags);

          const final = yield* waitUntilReady(
            `virtual edge network gateway ${gatewayId}`,
            findGateway(gatewayId),
          );
          return toAttributes(final);
        }),

        delete: Effect.fn(function* ({ output, session }) {
          const gatewayId = output.virtualEdgeNetworkGatewayId;
          const gateway = yield* findGateway(gatewayId);
          if (gateway === undefined) return;
          if (!isDeleted(gateway.State)) {
            yield* session.note(`Deleting virtual edge network gateway: ${gatewayId}`);
            yield* ec2.deleteVirtualEdgeNetworkGateway({
              VirtualEdgeNetworkGatewayId: gatewayId,
            });
          }
          yield* waitUntilGone(`virtual edge network gateway ${gatewayId}`, findGateway(gatewayId));
        }),
      };
    }),
  );
