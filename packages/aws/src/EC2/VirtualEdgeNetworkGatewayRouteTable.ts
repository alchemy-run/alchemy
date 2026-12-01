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

export type VirtualEdgeNetworkGatewayRouteTableId = string;

export interface VirtualEdgeNetworkGatewayRouteTableProps {
  /**
   * The virtual edge network gateway to create the route table in. Changing
   * it replaces the route table.
   */
  virtualEdgeNetworkGatewayId: string;

  /**
   * The address family of the route table. A route table carries routes of
   * one family only, and can only be associated with a secondary subnet whose
   * CIDR block is of that family. Changing it replaces the route table.
   */
  addressType: "ipv4" | "ipv6";

  /**
   * Tags to assign to the route table. Merged with the alchemy ownership tags
   * (`alchemy::stack`, `alchemy::stage`, `alchemy::id`).
   */
  tags?: Record<string, string>;
}

export interface VirtualEdgeNetworkGatewayRouteTable extends Resource<
  "AWS.EC2.VirtualEdgeNetworkGatewayRouteTable",
  VirtualEdgeNetworkGatewayRouteTableProps,
  {
    /**
     * The ID of the route table.
     */
    virtualEdgeNetworkGatewayRouteTableId: VirtualEdgeNetworkGatewayRouteTableId;

    /**
     * The Amazon Resource Name (ARN) of the route table.
     */
    virtualEdgeNetworkGatewayRouteTableArn: string | undefined;

    /**
     * The virtual edge network gateway that contains the route table.
     */
    virtualEdgeNetworkGatewayId: string;

    /**
     * The address family of the route table.
     */
    addressType: ec2.VirtualEdgeNetworkGatewayRouteTableAddressType | undefined;

    /**
     * The ID of the AWS account that owns the route table.
     */
    ownerId: string | undefined;

    /**
     * The Availability Zone of the route table.
     */
    availabilityZone: string | undefined;

    /**
     * The ID of the Availability Zone of the route table.
     */
    availabilityZoneId: string | undefined;

    /**
     * The state of the route table.
     */
    state: ec2.VirtualEdgeNetworkGatewayRouteTableState | undefined;

    /**
     * Tags on the route table, as observed.
     */
    tags: Record<string, string>;
  },
  never,
  Providers
> {}

/**
 * A route table of a {@link VirtualEdgeNetworkGateway}. It holds the routes
 * that decide where the gateway forwards traffic for the secondary subnets
 * associated with it, for one address family.
 *
 * The route table owns only its placement, address family and tags. Static
 * routes are separate {@link VirtualEdgeNetworkGatewayRoute} resources, and a
 * {@link VirtualEdgeNetworkGatewayRouteTableAssociation} applies the table to
 * a secondary subnet. Routes learned over BGP from a
 * {@link VirtualEdgeNetworkRouteServerPeer} join the same table.
 *
 * ### Creating a Route Table
 * **Example:** IPv4 route table
 * ```typescript
 * const routeTable = yield* AWS.EC2.VirtualEdgeNetworkGatewayRouteTable("EdgeRoutes", {
 *   virtualEdgeNetworkGatewayId: gateway.virtualEdgeNetworkGatewayId,
 *   addressType: "ipv4",
 * });
 * ```
 *
 * **Example:** IPv6 route table with tags
 * ```typescript
 * const routeTable = yield* AWS.EC2.VirtualEdgeNetworkGatewayRouteTable("EdgeRoutesV6", {
 *   virtualEdgeNetworkGatewayId: gateway.virtualEdgeNetworkGatewayId,
 *   addressType: "ipv6",
 *   tags: { Name: "edge-routes-v6" },
 * });
 * ```
 * Tags update in place. Changing the gateway or the address family replaces
 * the route table.
 *
 * @resource
 */
export const VirtualEdgeNetworkGatewayRouteTable = Resource<VirtualEdgeNetworkGatewayRouteTable>(
  "AWS.EC2.VirtualEdgeNetworkGatewayRouteTable",
);

const toAttributes = (routeTable: ec2.VirtualEdgeNetworkGatewayRouteTable) => ({
  virtualEdgeNetworkGatewayRouteTableId: routeTable.VirtualEdgeNetworkGatewayRouteTableId!,
  virtualEdgeNetworkGatewayRouteTableArn: routeTable.VirtualEdgeNetworkGatewayRouteTableArn,
  virtualEdgeNetworkGatewayId: routeTable.VirtualEdgeNetworkGatewayId!,
  addressType: routeTable.AddressType,
  ownerId: routeTable.OwnerId,
  availabilityZone: routeTable.AvailabilityZone,
  availabilityZoneId: routeTable.AvailabilityZoneId,
  state: routeTable.State,
  tags: tagListRecord(routeTable.Tags),
});

/**
 * The route table with this id, or `undefined` once it is gone. Observed
 * through a filter so a missing id is an empty page, not an error.
 */
const findRouteTable = (routeTableId: string) =>
  ec2.describeVirtualEdgeNetworkGatewayRouteTables
    .items({
      Filters: [{ Name: "virtual-edge-network-gateway-route-table-id", Values: [routeTableId] }],
    })
    .pipe(
      Stream.filter((routeTable) => routeTable.State !== "delete-complete"),
      Stream.runHead,
      Effect.map(Option.getOrUndefined),
    );

export const VirtualEdgeNetworkGatewayRouteTableProvider = () =>
  Provider.effect(
    VirtualEdgeNetworkGatewayRouteTable,
    Effect.gen(function* () {
      return {
        stables: [
          "virtualEdgeNetworkGatewayRouteTableId",
          "virtualEdgeNetworkGatewayRouteTableArn",
          "ownerId",
        ],

        list: () =>
          ec2.describeVirtualEdgeNetworkGatewayRouteTables.items({}).pipe(
            Stream.filter(
              (routeTable) =>
                routeTable.VirtualEdgeNetworkGatewayRouteTableId !== undefined &&
                routeTable.VirtualEdgeNetworkGatewayId !== undefined &&
                !isDeleted(routeTable.State),
            ),
            Stream.map(toAttributes),
            Stream.runCollect,
            Effect.map((chunk) => Array.from(chunk)),
            Effect.catchTag(VIRTUAL_EDGE_UNAVAILABLE, () => Effect.succeed([])),
          ),

        diff: Effect.fn(function* ({ news, olds }) {
          if (!isResolved(news)) return;
          if (
            olds.virtualEdgeNetworkGatewayId !== news.virtualEdgeNetworkGatewayId ||
            olds.addressType !== news.addressType
          ) {
            return { action: "replace" } as const;
          }
        }),

        read: Effect.fn(function* ({ id, output }) {
          if (!output?.virtualEdgeNetworkGatewayRouteTableId) return undefined;
          const routeTable = yield* findRouteTable(output.virtualEdgeNetworkGatewayRouteTableId);
          if (routeTable === undefined || isDeleted(routeTable.State)) return undefined;
          const attrs = toAttributes(routeTable);
          return (yield* hasAlchemyTags(id, attrs.tags)) ? attrs : Unowned(attrs);
        }),

        reconcile: Effect.fn(function* ({ id, news, output, session }) {
          const desiredTags = { ...news.tags, ...(yield* createInternalTags(id)) };

          // Observe — the cached id, when the route table behind it still exists.
          let routeTable = output?.virtualEdgeNetworkGatewayRouteTableId
            ? yield* findRouteTable(output.virtualEdgeNetworkGatewayRouteTableId)
            : undefined;
          if (routeTable !== undefined && isDeleted(routeTable.State)) routeTable = undefined;

          // Ensure — create the route table when it is missing.
          if (routeTable === undefined) {
            const created = yield* ec2.createVirtualEdgeNetworkGatewayRouteTable({
              VirtualEdgeNetworkGatewayId: news.virtualEdgeNetworkGatewayId,
              AddressType: news.addressType,
              TagSpecifications: [
                {
                  ResourceType: "virtual-edge-network-gateway-route-table",
                  Tags: createTagsList(desiredTags),
                },
              ],
            });
            const createdId =
              created.VirtualEdgeNetworkGatewayRouteTable!.VirtualEdgeNetworkGatewayRouteTableId!;
            yield* session.note(`Virtual edge network gateway route table created: ${createdId}`);
            routeTable = yield* waitUntilReady(
              `virtual edge network gateway route table ${createdId}`,
              findRouteTable(createdId),
            );
          }

          const routeTableId = routeTable.VirtualEdgeNetworkGatewayRouteTableId!;

          // Sync tags — observed cloud tags against desired.
          yield* syncEc2Tags(routeTableId, tagListRecord(routeTable.Tags), desiredTags);

          const final = yield* waitUntilReady(
            `virtual edge network gateway route table ${routeTableId}`,
            findRouteTable(routeTableId),
          );
          return toAttributes(final);
        }),

        delete: Effect.fn(function* ({ output, session }) {
          const routeTableId = output.virtualEdgeNetworkGatewayRouteTableId;
          const routeTable = yield* findRouteTable(routeTableId);
          if (routeTable === undefined) return;
          if (!isDeleted(routeTable.State)) {
            yield* session.note(
              `Deleting virtual edge network gateway route table: ${routeTableId}`,
            );
            yield* ec2.deleteVirtualEdgeNetworkGatewayRouteTable({
              VirtualEdgeNetworkGatewayRouteTableId: routeTableId,
            });
          }
          yield* waitUntilGone(
            `virtual edge network gateway route table ${routeTableId}`,
            findRouteTable(routeTableId),
          );
        }),
      };
    }),
  );
