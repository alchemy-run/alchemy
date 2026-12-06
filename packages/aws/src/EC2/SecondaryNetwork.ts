import * as ec2 from "@distilled.cloud/aws/ec2";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { createInternalTags, createTagsList, hasAlchemyTags } from "alchemy/Tags";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { nameTagFilter, single } from "../internal/Lookup.ts";
import { tagListRecord } from "../internal/Observe.ts";
import { isDeleted, syncEc2Tags, waitUntilGone, waitUntilReady } from "../internal/VirtualEdge.ts";
import type { Providers } from "../Providers.ts";

export type SecondaryNetworkId = string;

export interface SecondaryNetworkProps {
  /**
   * The kind of network. `rdma` carries east-west RDMA traffic between
   * supported instances; `virtual-edge` is the network of an EC2 at the edge
   * location, routed by a {@link VirtualEdgeGateway}. Changing it replaces
   * the network.
   */
  networkType: ec2.SecondaryNetworkType;

  /**
   * The IPv4 CIDR block of the network, between `/28` and `/12`. Pick one
   * that doesn't overlap your VPC's, so the instance's routing stays simple.
   * Changing it replaces the network.
   */
  ipv4CidrBlock: string;

  /**
   * The Availability Zone to create the network in. An `rdma` network is
   * regional and leaves it unset; a `virtual-edge` network takes the zone of
   * its edge location. Set this or {@link availabilityZoneId}, not both.
   * Changing it replaces the network.
   */
  availabilityZone?: string;

  /**
   * The ID of the Availability Zone to create the network in, e.g.
   * `use1-az1`. Set this or {@link availabilityZone}, not both. Changing it
   * replaces the network.
   */
  availabilityZoneId?: string;

  /**
   * Tags to assign to the network. Merged with the alchemy ownership tags
   * (`alchemy::stack`, `alchemy::stage`, `alchemy::id`).
   */
  tags?: Record<string, string>;
}

export interface SecondaryNetwork extends Resource<
  "AWS.EC2.SecondaryNetwork",
  SecondaryNetworkProps,
  {
    /**
     * The ID of the secondary network, e.g. `sn-0123456789abcdef0`.
     */
    secondaryNetworkId: SecondaryNetworkId;

    /**
     * The Amazon Resource Name (ARN) of the network.
     */
    secondaryNetworkArn: string | undefined;

    /**
     * The kind of network.
     */
    networkType: ec2.SecondaryNetworkType | undefined;

    /**
     * The network's IPv4 CIDR block.
     */
    ipv4CidrBlock: string | undefined;

    /**
     * The ID of the AWS account that owns the network.
     */
    ownerId: string | undefined;

    /**
     * The Availability Zone of the network, when it is pinned to one.
     */
    availabilityZone: string | undefined;

    /**
     * The ID of the Availability Zone of the network, when it is pinned to one.
     */
    availabilityZoneId: string | undefined;

    /**
     * The state of the network.
     */
    state: ec2.SecondaryNetworkState | undefined;

    /**
     * Tags on the network, as observed.
     */
    tags: Record<string, string>;
  },
  never,
  Providers,
  SecondaryNetworkLookup
> {}

/**
 * Props for {@link SecondaryNetwork.lookup}: find a secondary network this
 * stack doesn't manage, in the ambient account and region.
 */
export type SecondaryNetworkLookup =
  | {
      /** The network's id. */
      secondaryNetworkId: string;
    }
  | {
      /** The value of its `Name` tag; fails when several match. */
      name: string;
    };

/**
 * A secondary network is a network that sits beside a VPC: an instance
 * launched with a secondary interface is in both. Secondary networks run on
 * separate network infrastructure and carry only what the VPC can't: RDMA
 * traffic between GPU instances (`rdma`), or the edge traffic of EC2 at the
 * edge (`virtual-edge`). Security groups, network ACLs and flow logs don't
 * apply to them.
 *
 * A network holds {@link SecondarySubnet}s, which instances attach to through
 * the `secondaryInterfaces` of {@link Instance}. Everything but the tags is
 * fixed at creation: changing the type, CIDR block or zone replaces the
 * network.
 *
 * Instances that can join a secondary network are offered only for select
 * instance types: `rdma` through capacity reservations, and `virtual-edge`
 * through the EC2 at the edge preview. Without the preview, EC2 rejects a
 * `virtual-edge` network with `InvalidParameterValue`. The network itself is
 * free.
 *
 * ### Creating a Secondary Network
 * **Example:** RDMA network
 * ```typescript
 * const network = yield* AWS.EC2.SecondaryNetwork("Rdma", {
 *   networkType: "rdma",
 *   ipv4CidrBlock: "172.31.0.0/16",
 * });
 * ```
 *
 * **Example:** Network for an EC2 at the edge location
 * ```typescript
 * const network = yield* AWS.EC2.SecondaryNetwork("Edge", {
 *   networkType: "virtual-edge",
 *   ipv4CidrBlock: "10.100.0.0/22",
 *   availabilityZone: edgeZone,
 * });
 *
 * const gateway = yield* AWS.EC2.VirtualEdgeGateway("EdgeGateway", {
 *   secondaryNetworkId: network.secondaryNetworkId,
 * });
 * ```
 *
 * ### Looking up an existing network
 * `SecondaryNetwork.lookup` references a network Alchemy doesn't manage,
 * found by its id or its `Name` tag. It is read during plan/deploy and never
 * created, updated or deleted.
 *
 * **Example:** Add a subnet to an existing network
 * ```typescript
 * const network = AWS.EC2.SecondaryNetwork.lookup({ name: "rdma" });
 *
 * yield* AWS.EC2.SecondarySubnet("Gpu0", {
 *   secondaryNetworkId: network.secondaryNetworkId,
 *   ipv4CidrBlock: "172.31.0.0/24",
 *   availabilityZone: "us-east-2a",
 * });
 * ```
 *
 * @resource
 */
export const SecondaryNetwork = Resource<SecondaryNetwork>("AWS.EC2.SecondaryNetwork");

const toAttributes = (network: ec2.SecondaryNetwork) => ({
  secondaryNetworkId: network.SecondaryNetworkId!,
  secondaryNetworkArn: network.SecondaryNetworkArn,
  networkType: network.Type,
  ipv4CidrBlock: network.Ipv4CidrBlockAssociations?.[0]?.CidrBlock,
  ownerId: network.OwnerId,
  availabilityZone: network.AvailabilityZone,
  availabilityZoneId: network.AvailabilityZoneId,
  state: network.State,
  tags: tagListRecord(network.Tags),
});

/** The network with this id, or `undefined` once it is gone. */
const findNetwork = (secondaryNetworkId: string) =>
  ec2.describeSecondaryNetworks({ SecondaryNetworkIds: [secondaryNetworkId] }).pipe(
    Effect.map((page) =>
      page.SecondaryNetworks?.find(
        (network) => network.State !== "delete-complete" && network.SecondaryNetworkId,
      ),
    ),
    Effect.catchTag("InvalidSecondaryNetworkId.NotFound", () => Effect.undefined),
  );

export const SecondaryNetworkProvider = () =>
  Provider.effect(
    SecondaryNetwork,
    Effect.gen(function* () {
      return {
        stables: ["secondaryNetworkId", "secondaryNetworkArn", "ownerId"],

        list: () =>
          ec2.describeSecondaryNetworks.items({}).pipe(
            Stream.filter(
              (network) => network.SecondaryNetworkId !== undefined && !isDeleted(network.State),
            ),
            Stream.map(toAttributes),
            Stream.runCollect,
            Effect.map((chunk) => Array.from(chunk)),
          ),

        diff: Effect.fn(function* ({ news, olds }) {
          if (!isResolved(news)) return;
          if (
            olds.networkType !== news.networkType ||
            olds.ipv4CidrBlock !== news.ipv4CidrBlock ||
            olds.availabilityZone !== news.availabilityZone ||
            olds.availabilityZoneId !== news.availabilityZoneId
          ) {
            return { action: "replace" } as const;
          }
        }),

        lookup: Effect.fn(function* (props) {
          const found =
            "secondaryNetworkId" in props
              ? yield* findNetwork(props.secondaryNetworkId).pipe(
                  Effect.map((network) => (network ? [network] : [])),
                )
              : Array.from(
                  yield* ec2.describeSecondaryNetworks
                    .items({ Filters: [nameTagFilter(props.name)] })
                    .pipe(Stream.runCollect),
                );
          const match = yield* single(
            "AWS.EC2.SecondaryNetwork",
            "secondaryNetworkId" in props ? props.secondaryNetworkId : `Name=${props.name}`,
            found.filter((network) => !isDeleted(network.State)),
            (network) => network.SecondaryNetworkId,
          );
          return match?.SecondaryNetworkId ? toAttributes(match) : undefined;
        }),

        read: Effect.fn(function* ({ id, output }) {
          if (!output?.secondaryNetworkId) return undefined;
          const network = yield* findNetwork(output.secondaryNetworkId);
          if (network === undefined || isDeleted(network.State)) return undefined;
          const attrs = toAttributes(network);
          return (yield* hasAlchemyTags(id, attrs.tags)) ? attrs : Unowned(attrs);
        }),

        reconcile: Effect.fn(function* ({ id, instanceId, news, output, session }) {
          const desiredTags = { ...news.tags, ...(yield* createInternalTags(id)) };

          // Observe — the cached id, when the network behind it still exists.
          let network = output?.secondaryNetworkId
            ? yield* findNetwork(output.secondaryNetworkId)
            : undefined;
          if (network !== undefined && isDeleted(network.State)) network = undefined;

          // Ensure — create the network when it is missing. The client token
          // is this generation, so a create retried after a lost reply returns
          // the network the first call made.
          if (network === undefined) {
            const created = yield* ec2.createSecondaryNetwork({
              NetworkType: news.networkType,
              Ipv4CidrBlock: news.ipv4CidrBlock,
              AvailabilityZone: news.availabilityZone,
              AvailabilityZoneId: news.availabilityZoneId,
              ClientToken: instanceId,
              TagSpecifications: [
                { ResourceType: "secondary-network", Tags: createTagsList(desiredTags) },
              ],
            });
            const createdId = created.SecondaryNetwork!.SecondaryNetworkId!;
            yield* session.note(`Secondary network created: ${createdId}`);
            network = yield* waitUntilReady(
              `secondary network ${createdId}`,
              findNetwork(createdId),
            );
          }

          const networkId = network.SecondaryNetworkId!;

          // Sync tags — observed cloud tags against desired.
          yield* syncEc2Tags(networkId, tagListRecord(network.Tags), desiredTags);

          const final = yield* waitUntilReady(
            `secondary network ${networkId}`,
            findNetwork(networkId),
          );
          return toAttributes(final);
        }),

        delete: Effect.fn(function* ({ output, session }) {
          const networkId = output.secondaryNetworkId;
          let network = yield* findNetwork(networkId);
          if (network === undefined) return;
          // A network still being created can't be deleted yet.
          // One whose create failed is deleted like any other.
          if (network.State === "create-in-progress") {
            network = yield* waitUntilReady(
              `secondary network ${networkId}`,
              findNetwork(networkId),
            ).pipe(Effect.catchTag("VirtualEdgeOperationFailed", () => findNetwork(networkId)));
            if (network === undefined) return;
          }
          if (!isDeleted(network.State)) {
            yield* session.note(`Deleting secondary network: ${networkId}`);
            yield* ec2.deleteSecondaryNetwork({ SecondaryNetworkId: networkId }).pipe(
              // A subnet or gateway deleted just before is still on its way out.
              Effect.retry({
                while: (error) => error._tag === "DependencyViolation",
                schedule: Schedule.spaced("3 seconds"),
                times: 15,
              }),
              // Already gone, or already deleting.
              Effect.catchTag(
                ["InvalidSecondaryNetworkId.NotFound", "InvalidState"],
                () => Effect.void,
              ),
            );
          }
          yield* waitUntilGone(`secondary network ${networkId}`, findNetwork(networkId));
        }),
      };
    }),
  );
