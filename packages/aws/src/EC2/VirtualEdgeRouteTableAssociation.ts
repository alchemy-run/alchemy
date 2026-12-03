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
} from "../internal/VirtualEdge.ts";
import type { Providers } from "../Providers.ts";

export type VirtualEdgeRouteTableAssociationId = string;

/**
 * How the association treats routes that route server peers in the secondary
 * subnet advertise over BGP.
 */
export interface VirtualEdgeRouteTableAssociationBgpOptions {
  /**
   * Whether routes that route server peers advertise are propagated to the
   * forwarding information base (FIB). When `false`, peers still establish
   * BGP sessions and their routes join the routing information base (RIB),
   * but none of them carry traffic.
   * @default true
   */
  routePropagationEnabled?: boolean;

  /**
   * The longest prefix a route server peer may advertise. More specific
   * routes are filtered out of the FIB. Between 12 and 28 for an IPv4 route
   * table, 44 and 64 for an IPv6 one. No limit applies when omitted.
   */
  maxPrefixLength?: number;
}

export interface VirtualEdgeRouteTableAssociationProps {
  /**
   * The virtual edge network gateway route table to associate. Its address
   * family must match the secondary subnet's CIDR block. Changing it replaces
   * the association.
   */
  virtualEdgeRouteTableId: string;

  /**
   * The secondary subnet to associate the route table with. It must be in
   * the same secondary network as the route table's gateway. Changing it
   * replaces the association.
   */
  secondarySubnetId: string;

  /**
   * BGP options for routes advertised by route server peers in the secondary
   * subnet. EC2 has no call to change them, so a change replaces the
   * association.
   */
  bgpOptions?: VirtualEdgeRouteTableAssociationBgpOptions;

  /**
   * Tags to assign to the association. Merged with the alchemy ownership tags
   * (`alchemy::stack`, `alchemy::stage`, `alchemy::id`).
   */
  tags?: Record<string, string>;
}

export interface VirtualEdgeRouteTableAssociation extends Resource<
  "AWS.EC2.VirtualEdgeRouteTableAssociation",
  VirtualEdgeRouteTableAssociationProps,
  {
    /**
     * The ID of the association.
     */
    virtualEdgeRouteTableAssociationId: VirtualEdgeRouteTableAssociationId;

    /**
     * The Amazon Resource Name (ARN) of the association.
     */
    virtualEdgeRouteTableAssociationArn: string | undefined;

    /**
     * The associated virtual edge network gateway route table.
     */
    virtualEdgeRouteTableId: string;

    /**
     * The associated secondary subnet.
     */
    secondarySubnetId: string;

    /**
     * The BGP options in effect, including the defaults EC2 applied.
     */
    bgpOptions: {
      routePropagationEnabled: boolean | undefined;
      maxPrefixLength: number | undefined;
    };

    /**
     * The ID of the AWS account that owns the association.
     */
    ownerId: string | undefined;

    /**
     * The Availability Zone of the association.
     */
    availabilityZone: string | undefined;

    /**
     * The ID of the Availability Zone of the association.
     */
    availabilityZoneId: string | undefined;

    /**
     * The state of the association.
     */
    state: ec2.VirtualEdgeNetworkGatewayRouteTableAssociationState | undefined;

    /**
     * Tags on the association, as observed.
     */
    tags: Record<string, string>;
  },
  never,
  Providers
> {}

/**
 * Associates a {@link VirtualEdgeRouteTable} with a secondary
 * subnet, so the gateway routes that subnet's traffic by the table. The
 * association also decides what happens to routes that the subnet's
 * {@link VirtualEdgeRouteServerPeer}s advertise over BGP.
 *
 * The EC2 API calls this resource `VirtualEdgeNetworkGatewayRouteTableAssociation`.
 *
 * ### Associating a Route Table
 * **Example:** Associate a route table with a secondary subnet
 * ```typescript
 * yield* AWS.EC2.VirtualEdgeRouteTableAssociation("EdgeSubnetRoutes", {
 *   virtualEdgeRouteTableId: routeTable.virtualEdgeRouteTableId,
 *   secondarySubnetId: "ss-0123456789abcdef0",
 * });
 * ```
 *
 * ### Controlling BGP routes
 * **Example:** Limit how specific advertised routes may be
 * ```typescript
 * yield* AWS.EC2.VirtualEdgeRouteTableAssociation("EdgeSubnetRoutes", {
 *   virtualEdgeRouteTableId: routeTable.virtualEdgeRouteTableId,
 *   secondarySubnetId: "ss-0123456789abcdef0",
 *   bgpOptions: { maxPrefixLength: 24 },
 * });
 * ```
 *
 * **Example:** Accept BGP sessions without using their routes
 * ```typescript
 * yield* AWS.EC2.VirtualEdgeRouteTableAssociation("EdgeSubnetRoutes", {
 *   virtualEdgeRouteTableId: routeTable.virtualEdgeRouteTableId,
 *   secondarySubnetId: "ss-0123456789abcdef0",
 *   bgpOptions: { routePropagationEnabled: false },
 * });
 * ```
 * Advertised routes still appear in the route table's RIB, marked as
 * filtered. Changing `bgpOptions` replaces the association, deleting the old
 * one first.
 *
 * @resource
 */
export const VirtualEdgeRouteTableAssociation = Resource<VirtualEdgeRouteTableAssociation>(
  "AWS.EC2.VirtualEdgeRouteTableAssociation",
);

const toAttributes = (association: ec2.VirtualEdgeNetworkGatewayRouteTableAssociation) => ({
  virtualEdgeRouteTableAssociationId: association.VirtualEdgeNetworkGatewayRouteTableAssociationId!,
  virtualEdgeRouteTableAssociationArn:
    association.VirtualEdgeNetworkGatewayRouteTableAssociationArn,
  virtualEdgeRouteTableId: association.VirtualEdgeNetworkGatewayRouteTableId!,
  secondarySubnetId: association.SecondarySubnetId!,
  bgpOptions: {
    routePropagationEnabled: association.BgpOptions?.RoutePropagationEnabled,
    maxPrefixLength: association.BgpOptions?.RouteFilter?.MaxPrefixLength,
  },
  ownerId: association.OwnerId,
  availabilityZone: association.AvailabilityZone,
  availabilityZoneId: association.AvailabilityZoneId,
  state: association.State,
  tags: tagListRecord(association.Tags),
});

/**
 * The association with this id, or `undefined` once it is gone. Observed
 * through a filter so a missing id is an empty page, not an error.
 */
const findAssociation = (associationId: string) =>
  ec2.describeVirtualEdgeNetworkGatewayRouteTableAssociations
    .items({
      Filters: [
        {
          Name: "virtual-edge-network-gateway-route-table-association-id",
          Values: [associationId],
        },
      ],
    })
    .pipe(
      Stream.filter((association) => association.State !== "delete-complete"),
      Stream.runHead,
      Effect.map(Option.getOrUndefined),
    );

export const VirtualEdgeRouteTableAssociationProvider = () =>
  Provider.effect(
    VirtualEdgeRouteTableAssociation,
    Effect.gen(function* () {
      return {
        stables: [
          "virtualEdgeRouteTableAssociationId",
          "virtualEdgeRouteTableAssociationArn",
          "ownerId",
        ],

        list: () =>
          ec2.describeVirtualEdgeNetworkGatewayRouteTableAssociations.items({}).pipe(
            Stream.filter(
              (association) =>
                association.VirtualEdgeNetworkGatewayRouteTableAssociationId !== undefined &&
                association.VirtualEdgeNetworkGatewayRouteTableId !== undefined &&
                association.SecondarySubnetId !== undefined &&
                !isDeleted(association.State),
            ),
            Stream.map(toAttributes),
            Stream.runCollect,
            Effect.map((chunk) => Array.from(chunk)),
            Effect.catchTag(VIRTUAL_EDGE_UNAVAILABLE, () => Effect.succeed([])),
          ),

        diff: Effect.fn(function* ({ news, olds }) {
          if (!isResolved(news)) return;
          if (
            olds.virtualEdgeRouteTableId !== news.virtualEdgeRouteTableId ||
            olds.secondarySubnetId !== news.secondarySubnetId ||
            (olds.bgpOptions?.routePropagationEnabled ?? true) !==
              (news.bgpOptions?.routePropagationEnabled ?? true) ||
            olds.bgpOptions?.maxPrefixLength !== news.bgpOptions?.maxPrefixLength
          ) {
            // Delete first: a change of BGP options keeps the same route table
            // and subnet, and the replacement can't be created beside the
            // association it replaces.
            return { action: "replace", deleteFirst: true } as const;
          }
        }),

        read: Effect.fn(function* ({ id, output }) {
          if (!output?.virtualEdgeRouteTableAssociationId) return undefined;
          const association = yield* findAssociation(output.virtualEdgeRouteTableAssociationId);
          if (association === undefined || isDeleted(association.State)) return undefined;
          const attrs = toAttributes(association);
          return (yield* hasAlchemyTags(id, attrs.tags)) ? attrs : Unowned(attrs);
        }),

        reconcile: Effect.fn(function* ({ id, news, output, session }) {
          const desiredTags = { ...news.tags, ...(yield* createInternalTags(id)) };

          // Observe — the cached id, when the association behind it still exists.
          let association = output?.virtualEdgeRouteTableAssociationId
            ? yield* findAssociation(output.virtualEdgeRouteTableAssociationId)
            : undefined;
          if (association !== undefined && isDeleted(association.State)) association = undefined;

          // Ensure — create the association when it is missing.
          if (association === undefined) {
            const created = yield* ec2.createVirtualEdgeNetworkGatewayRouteTableAssociation({
              VirtualEdgeNetworkGatewayRouteTableId: news.virtualEdgeRouteTableId,
              SecondarySubnetId: news.secondarySubnetId,
              BgpOptions:
                news.bgpOptions === undefined
                  ? undefined
                  : {
                      RoutePropagationEnabled: news.bgpOptions.routePropagationEnabled,
                      RouteFilter:
                        news.bgpOptions.maxPrefixLength === undefined
                          ? undefined
                          : { MaxPrefixLength: news.bgpOptions.maxPrefixLength },
                    },
              TagSpecifications: [
                {
                  ResourceType: "virtual-edge-network-gateway-route-table-association",
                  Tags: createTagsList(desiredTags),
                },
              ],
            });
            const createdId =
              created.VirtualEdgeNetworkGatewayRouteTableAssociation!
                .VirtualEdgeNetworkGatewayRouteTableAssociationId!;
            yield* session.note(
              `Virtual edge network gateway route table associated: ${createdId}`,
            );
            association = yield* waitUntilReady(
              `virtual edge network gateway route table association ${createdId}`,
              findAssociation(createdId),
            );
          }

          const associationId = association.VirtualEdgeNetworkGatewayRouteTableAssociationId!;

          // Sync tags — observed cloud tags against desired. The route table,
          // subnet and BGP options have no update call; `diff` replaces.
          yield* syncEc2Tags(associationId, tagListRecord(association.Tags), desiredTags);

          const final = yield* waitUntilReady(
            `virtual edge network gateway route table association ${associationId}`,
            findAssociation(associationId),
          );
          return toAttributes(final);
        }),

        delete: Effect.fn(function* ({ output, session }) {
          const associationId = output.virtualEdgeRouteTableAssociationId;
          const association = yield* findAssociation(associationId);
          if (association === undefined) return;
          if (!isDeleted(association.State)) {
            yield* session.note(
              `Deleting virtual edge network gateway route table association: ${associationId}`,
            );
            yield* ec2.deleteVirtualEdgeNetworkGatewayRouteTableAssociation({
              VirtualEdgeNetworkGatewayRouteTableAssociationId: associationId,
            });
          }
          yield* waitUntilGone(
            `virtual edge network gateway route table association ${associationId}`,
            findAssociation(associationId),
          );
        }),
      };
    }),
  );
