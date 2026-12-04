import * as ec2 from "@distilled.cloud/aws/ec2";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { createInternalTags, createTagsList, hasAlchemyTags } from "alchemy/Tags";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { nameTagFilter, single } from "../internal/Lookup.ts";
import { tagListRecord } from "../internal/Observe.ts";
import { isDeleted, syncEc2Tags, waitUntilGone, waitUntilReady } from "../internal/VirtualEdge.ts";
import type { Providers } from "../Providers.ts";

export type SecondarySubnetId = string;

export interface SecondarySubnetProps {
  /**
   * The secondary network to create the subnet in. Changing it replaces the
   * subnet.
   */
  secondaryNetworkId: string;

  /**
   * The IPv4 CIDR block of the subnet, between `/28` and `/12`, inside the
   * network's block and clear of its other subnets. EC2 reserves the first
   * four addresses and the last one. Changing it replaces the subnet.
   */
  ipv4CidrBlock: string;

  /**
   * An IPv6 CIDR block for the subnet. Changing it replaces the subnet.
   */
  ipv6CidrBlock?: string;

  /**
   * The Availability Zone of the subnet. Instances attach to it from a VPC
   * subnet in the same zone. Set this or {@link availabilityZoneId}, not
   * both. Changing it replaces the subnet.
   */
  availabilityZone?: string;

  /**
   * The ID of the Availability Zone of the subnet, e.g. `use2-az1`. AWS
   * prefers it to {@link availabilityZone} because it names the same zone in
   * every account. Changing it replaces the subnet.
   */
  availabilityZoneId?: string;

  /**
   * Tags to assign to the subnet. Merged with the alchemy ownership tags
   * (`alchemy::stack`, `alchemy::stage`, `alchemy::id`).
   */
  tags?: Record<string, string>;
}

export interface SecondarySubnet extends Resource<
  "AWS.EC2.SecondarySubnet",
  SecondarySubnetProps,
  {
    /**
     * The ID of the secondary subnet, e.g. `ss-0123456789abcdef0`.
     */
    secondarySubnetId: SecondarySubnetId;

    /**
     * The Amazon Resource Name (ARN) of the subnet.
     */
    secondarySubnetArn: string | undefined;

    /**
     * The secondary network that contains the subnet.
     */
    secondaryNetworkId: string;

    /**
     * The kind of network the subnet belongs to.
     */
    networkType: ec2.SecondaryNetworkType | undefined;

    /**
     * The subnet's IPv4 CIDR block.
     */
    ipv4CidrBlock: string | undefined;

    /**
     * The subnet's IPv6 CIDR block, if it has one.
     */
    ipv6CidrBlock: string | undefined;

    /**
     * The ID of the AWS account that owns the subnet.
     */
    ownerId: string | undefined;

    /**
     * The Availability Zone of the subnet.
     */
    availabilityZone: string | undefined;

    /**
     * The ID of the Availability Zone of the subnet.
     */
    availabilityZoneId: string | undefined;

    /**
     * The state of the subnet.
     */
    state: ec2.SecondarySubnetState | undefined;

    /**
     * Tags on the subnet, as observed.
     */
    tags: Record<string, string>;
  },
  never,
  Providers,
  SecondarySubnetLookup
> {}

/**
 * Props for {@link SecondarySubnet.lookup}: find a secondary subnet this
 * stack doesn't manage, in the ambient account and region.
 */
export type SecondarySubnetLookup =
  | {
      /** The subnet's id. */
      secondarySubnetId: string;
    }
  | {
      /** The value of its `Name` tag; fails when several match. */
      name: string;
    };

/**
 * A secondary subnet is one Availability Zone's slice of a
 * {@link SecondaryNetwork}. An instance joins it through a secondary
 * interface, which it gets at launch from the `secondaryInterfaces` of
 * {@link Instance} and keeps until it is terminated.
 *
 * Instances in the same secondary subnet reach each other directly; other
 * subnets of the network are reached through a static route EC2 hands out
 * over DHCP. Everything but the tags is fixed at creation: changing the
 * network, a CIDR block or the zone replaces the subnet.
 *
 * ### Creating a Secondary Subnet
 * **Example:** One subnet per zone of an RDMA network
 * ```typescript
 * const network = yield* AWS.EC2.SecondaryNetwork("Rdma", {
 *   networkType: "rdma",
 *   ipv4CidrBlock: "172.31.0.0/16",
 * });
 *
 * const subnet = yield* AWS.EC2.SecondarySubnet("RdmaA", {
 *   secondaryNetworkId: network.secondaryNetworkId,
 *   ipv4CidrBlock: "172.31.24.0/24",
 *   availabilityZone: "us-east-2a",
 * });
 * ```
 *
 * **Example:** Edge subnet for a virtual edge network
 * ```typescript
 * const subnet = yield* AWS.EC2.SecondarySubnet("Edge", {
 *   secondaryNetworkId: network.secondaryNetworkId,
 *   ipv4CidrBlock: "10.100.0.0/24",
 *   availabilityZone: edgeZone,
 * });
 *
 * yield* AWS.EC2.VirtualEdgeRouteTableAssociation("EdgeRoutes", {
 *   virtualEdgeRouteTableId: routeTable.virtualEdgeRouteTableId,
 *   secondarySubnetId: subnet.secondarySubnetId,
 * });
 * ```
 *
 * ### Attaching instances
 * **Example:** Instance with a secondary interface
 * ```typescript
 * yield* AWS.EC2.Instance("Worker", {
 *   imageId,
 *   instanceType,
 *   subnetId: vpcSubnet.subnetId,
 *   secondaryInterfaces: [
 *     { secondarySubnetId: subnet.secondarySubnetId, networkCardIndex: 1 },
 *   ],
 * });
 * ```
 *
 * @resource
 */
export const SecondarySubnet = Resource<SecondarySubnet>("AWS.EC2.SecondarySubnet");

const toAttributes = (subnet: ec2.SecondarySubnet) => ({
  secondarySubnetId: subnet.SecondarySubnetId!,
  secondarySubnetArn: subnet.SecondarySubnetArn,
  secondaryNetworkId: subnet.SecondaryNetworkId!,
  networkType: subnet.SecondaryNetworkType,
  ipv4CidrBlock: subnet.Ipv4CidrBlockAssociations?.[0]?.CidrBlock,
  ipv6CidrBlock: subnet.Ipv6CidrBlockAssociations?.[0]?.Ipv6CidrBlock,
  ownerId: subnet.OwnerId,
  availabilityZone: subnet.AvailabilityZone,
  availabilityZoneId: subnet.AvailabilityZoneId,
  state: subnet.State,
  tags: tagListRecord(subnet.Tags),
});

/** The subnet with this id, or `undefined` once it is gone. */
const findSubnet = (secondarySubnetId: string) =>
  ec2.describeSecondarySubnets({ SecondarySubnetIds: [secondarySubnetId] }).pipe(
    Effect.map((page) =>
      page.SecondarySubnets?.find(
        (subnet) => subnet.State !== "delete-complete" && subnet.SecondarySubnetId,
      ),
    ),
    Effect.catchTag("InvalidSecondarySubnetId.NotFound", () => Effect.undefined),
  );

export const SecondarySubnetProvider = () =>
  Provider.effect(
    SecondarySubnet,
    Effect.gen(function* () {
      return {
        stables: ["secondarySubnetId", "secondarySubnetArn", "secondaryNetworkId", "ownerId"],

        list: () =>
          ec2.describeSecondarySubnets.items({}).pipe(
            Stream.filter(
              (subnet) =>
                subnet.SecondarySubnetId !== undefined &&
                subnet.SecondaryNetworkId !== undefined &&
                !isDeleted(subnet.State),
            ),
            Stream.map(toAttributes),
            Stream.runCollect,
            Effect.map((chunk) => Array.from(chunk)),
          ),

        diff: Effect.fn(function* ({ news, olds }) {
          if (!isResolved(news)) return;
          if (
            olds.secondaryNetworkId !== news.secondaryNetworkId ||
            olds.ipv4CidrBlock !== news.ipv4CidrBlock ||
            olds.ipv6CidrBlock !== news.ipv6CidrBlock ||
            olds.availabilityZone !== news.availabilityZone ||
            olds.availabilityZoneId !== news.availabilityZoneId
          ) {
            return { action: "replace" } as const;
          }
        }),

        lookup: Effect.fn(function* (props) {
          const found =
            "secondarySubnetId" in props
              ? yield* findSubnet(props.secondarySubnetId).pipe(
                  Effect.map((subnet) => (subnet ? [subnet] : [])),
                )
              : Array.from(
                  yield* ec2.describeSecondarySubnets
                    .items({ Filters: [nameTagFilter(props.name)] })
                    .pipe(Stream.runCollect),
                );
          const match = yield* single(
            "AWS.EC2.SecondarySubnet",
            "secondarySubnetId" in props ? props.secondarySubnetId : `Name=${props.name}`,
            found.filter((subnet) => !isDeleted(subnet.State)),
            (subnet) => subnet.SecondarySubnetId,
          );
          return match?.SecondarySubnetId && match.SecondaryNetworkId
            ? toAttributes(match)
            : undefined;
        }),

        read: Effect.fn(function* ({ id, output }) {
          if (!output?.secondarySubnetId) return undefined;
          const subnet = yield* findSubnet(output.secondarySubnetId);
          if (subnet === undefined || isDeleted(subnet.State)) return undefined;
          const attrs = toAttributes(subnet);
          return (yield* hasAlchemyTags(id, attrs.tags)) ? attrs : Unowned(attrs);
        }),

        reconcile: Effect.fn(function* ({ id, instanceId, news, output, session }) {
          const desiredTags = { ...news.tags, ...(yield* createInternalTags(id)) };

          // Observe — the cached id, when the subnet behind it still exists.
          let subnet = output?.secondarySubnetId
            ? yield* findSubnet(output.secondarySubnetId)
            : undefined;
          if (subnet !== undefined && isDeleted(subnet.State)) subnet = undefined;

          // Ensure — create the subnet when it is missing. The client token is
          // this generation, so a create retried after a lost reply returns
          // the subnet the first call made.
          if (subnet === undefined) {
            const created = yield* ec2.createSecondarySubnet({
              SecondaryNetworkId: news.secondaryNetworkId,
              Ipv4CidrBlock: news.ipv4CidrBlock,
              Ipv6CidrBlock: news.ipv6CidrBlock,
              AvailabilityZone: news.availabilityZone,
              AvailabilityZoneId: news.availabilityZoneId,
              ClientToken: instanceId,
              TagSpecifications: [
                { ResourceType: "secondary-subnet", Tags: createTagsList(desiredTags) },
              ],
            });
            const createdId = created.SecondarySubnet!.SecondarySubnetId!;
            yield* session.note(`Secondary subnet created: ${createdId}`);
            subnet = yield* waitUntilReady(`secondary subnet ${createdId}`, findSubnet(createdId));
          }

          const subnetId = subnet.SecondarySubnetId!;

          // Sync tags — observed cloud tags against desired.
          yield* syncEc2Tags(subnetId, tagListRecord(subnet.Tags), desiredTags);

          const final = yield* waitUntilReady(`secondary subnet ${subnetId}`, findSubnet(subnetId));
          return toAttributes(final);
        }),

        delete: Effect.fn(function* ({ output, session }) {
          const subnetId = output.secondarySubnetId;
          let subnet = yield* findSubnet(subnetId);
          if (subnet === undefined) return;
          // A subnet still being created can't be deleted yet. One whose
          // create failed is deleted like any other.
          if (subnet.State === "create-in-progress") {
            subnet = yield* waitUntilReady(
              `secondary subnet ${subnetId}`,
              findSubnet(subnetId),
            ).pipe(Effect.catchTag("VirtualEdgeOperationFailed", () => findSubnet(subnetId)));
            if (subnet === undefined) return;
          }
          if (!isDeleted(subnet.State)) {
            yield* session.note(`Deleting secondary subnet: ${subnetId}`);
            yield* ec2.deleteSecondarySubnet({ SecondarySubnetId: subnetId }).pipe(
              // Already gone, or already deleting.
              Effect.catchTag(
                ["InvalidSecondarySubnetId.NotFound", "InvalidState"],
                () => Effect.void,
              ),
            );
          }
          yield* waitUntilGone(`secondary subnet ${subnetId}`, findSubnet(subnetId));
        }),
      };
    }),
  );
