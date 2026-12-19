import * as ec2 from "@distilled.cloud/aws/ec2";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { createInternalTags, createTagsList, hasAlchemyTags } from "alchemy/Tags";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { AWSEnvironment } from "../Environment.ts";
import { nameTagFilter, single } from "../internal/Lookup.ts";
import { tagListRecord } from "../internal/Observe.ts";
import { syncEc2Tags } from "../internal/VirtualEdge.ts";
import { partitionOf } from "../Partition.ts";
import type { Providers } from "../Providers.ts";

export type DedicatedHostId = string;

export interface DedicatedHostProps {
  /**
   * The Availability Zone to allocate the host in. Set this or
   * {@link availabilityZoneId}. Changing it replaces the host.
   */
  availabilityZone?: string;

  /**
   * The ID of the Availability Zone to allocate the host in, e.g.
   * `use1-az1`. Set this or {@link availabilityZone}. Changing it replaces
   * the host.
   */
  availabilityZoneId?: string;

  /**
   * The one instance type the host runs, e.g. `m5.large`. Set this or
   * {@link instanceFamily}. Changing it replaces the host.
   */
  instanceType?: string;

  /**
   * The instance family the host runs, e.g. `m5`. The host then takes
   * instances of any size in that family, mixed. Set this or
   * {@link instanceType}. Changing it replaces the host.
   */
  instanceFamily?: string;

  /**
   * Whether instances launched with `tenancy: "host"` and no `hostId` may be
   * placed on this host. With `"off"`, only instances that name the host
   * land on it. Updated in place.
   * @default "off"
   */
  autoPlacement?: "on" | "off";

  /**
   * Whether EC2 moves the host's instances to a new host when the hardware
   * fails. Updated in place.
   * @default "off"
   */
  hostRecovery?: "on" | "off";

  /**
   * Whether EC2 moves the host's instances to a new host for scheduled
   * maintenance. Updated in place.
   */
  hostMaintenance?: "on" | "off";

  /**
   * The ARN of the AWS Outpost to allocate the host on. Changing it replaces
   * the host.
   */
  outpostArn?: string;

  /**
   * Tags to assign to the host. Merged with the alchemy ownership tags
   * (`alchemy::stack`, `alchemy::stage`, `alchemy::id`).
   */
  tags?: Record<string, string>;
}

export interface DedicatedHost extends Resource<
  "AWS.EC2.DedicatedHost",
  DedicatedHostProps,
  {
    /**
     * The ID of the host, e.g. `h-0123456789abcdef0`.
     */
    hostId: DedicatedHostId;

    /**
     * The Amazon Resource Name (ARN) of the host.
     */
    hostArn: string;

    /**
     * The Availability Zone of the host.
     */
    availabilityZone: string | undefined;

    /**
     * The ID of the Availability Zone of the host.
     */
    availabilityZoneId: string | undefined;

    /**
     * The instance type the host runs, when it runs one type.
     */
    instanceType: string | undefined;

    /**
     * The instance family the host runs.
     */
    instanceFamily: string | undefined;

    /**
     * The host's physical cores.
     */
    cores: number | undefined;

    /**
     * The host's sockets.
     */
    sockets: number | undefined;

    /**
     * The host's vCPUs.
     */
    totalVCpus: number | undefined;

    /**
     * Whether untargeted `tenancy: "host"` instances may land on the host.
     */
    autoPlacement: ec2.AutoPlacement | undefined;

    /**
     * Whether EC2 recovers the host's instances onto a new host.
     */
    hostRecovery: ec2.HostRecovery | undefined;

    /**
     * Whether EC2 moves the host's instances for scheduled maintenance.
     */
    hostMaintenance: ec2.HostMaintenance | undefined;

    /**
     * The allocation state of the host.
     */
    state: ec2.AllocationState | undefined;

    /**
     * Tags on the host, as observed.
     */
    tags: Record<string, string>;
  },
  never,
  Providers,
  DedicatedHostLookup
> {}

/**
 * Props for {@link DedicatedHost.lookup}: find a host this stack doesn't
 * manage, in the ambient account and region.
 */
export type DedicatedHostLookup =
  | {
      /** The host's id. */
      hostId: string;
    }
  | {
      /** The value of its `Name` tag; fails when several match. */
      name: string;
    };

/**
 * EC2 couldn't allocate, modify or release a Dedicated Host.
 */
export class DedicatedHostOperationFailed extends Data.TaggedError("DedicatedHostOperationFailed")<{
  readonly message: string;
  /** The host, when EC2 named one. */
  readonly hostId: string | undefined;
  /** The EC2 error code, e.g. `Client.InvalidHostState`. */
  readonly code: string | undefined;
}> {}

/**
 * A Dedicated Host is a physical server allocated to your account. The
 * instances you place on it share it with no other AWS account, which some
 * software licences and compliance rules require, and you see its sockets
 * and cores. EC2 at the edge runs only on Dedicated Hosts.
 *
 * The host is billed per second while it is allocated, whether or not
 * instances run on it, so destroying it stops the charge. Instances land on
 * it through the `hostId` or `tenancy` of {@link Instance}.
 *
 * The zone, the instance type or family and the Outpost are fixed at
 * allocation: changing one replaces the host. Auto-placement, host recovery,
 * host maintenance and tags update in place.
 *
 * ### Allocating a host
 * **Example:** Host for one instance family
 * ```typescript
 * const host = yield* AWS.EC2.DedicatedHost("Host", {
 *   availabilityZone: "us-west-2a",
 *   instanceFamily: "m5",
 * });
 * ```
 *
 * **Example:** Host that takes untargeted instances and recovers them
 * ```typescript
 * const host = yield* AWS.EC2.DedicatedHost("Host", {
 *   availabilityZone: "us-west-2a",
 *   instanceType: "m5.large",
 *   autoPlacement: "on",
 *   hostRecovery: "on",
 * });
 * ```
 *
 * ### Placing instances
 * **Example:** Instance on a specific host
 * ```typescript
 * const host = yield* AWS.EC2.DedicatedHost("Host", {
 *   availabilityZone: "us-west-2a",
 *   instanceFamily: "m5",
 * });
 *
 * yield* AWS.EC2.Instance("Server", {
 *   imageId,
 *   instanceType: "m5.large",
 *   subnetId: subnet.subnetId,
 *   hostId: host.hostId,
 * });
 * ```
 *
 * @resource
 */
export const DedicatedHost = Resource<DedicatedHost>("AWS.EC2.DedicatedHost");

/** States a host is in once it no longer exists for us. */
const isReleased = (state: string | undefined) =>
  state === "released" || state === "released-permanent-failure";

const settle = { schedule: Schedule.spaced("3 seconds"), times: 20 } as const;

export const DedicatedHostProvider = () =>
  Provider.effect(
    DedicatedHost,
    Effect.gen(function* () {
      const toAttributes = Effect.fn(function* (host: ec2.Host) {
        const { accountId, region } = yield* AWSEnvironment.current;
        const hostId = host.HostId!;
        return {
          hostId,
          hostArn: `arn:${partitionOf(region)}:ec2:${region}:${host.OwnerId ?? accountId}:dedicated-host/${hostId}`,
          availabilityZone: host.AvailabilityZone,
          availabilityZoneId: host.AvailabilityZoneId,
          instanceType: host.HostProperties?.InstanceType,
          instanceFamily: host.HostProperties?.InstanceFamily,
          cores: host.HostProperties?.Cores,
          sockets: host.HostProperties?.Sockets,
          totalVCpus: host.HostProperties?.TotalVCpus,
          autoPlacement: host.AutoPlacement,
          hostRecovery: host.HostRecovery,
          hostMaintenance: host.HostMaintenance,
          state: host.State,
          tags: tagListRecord(host.Tags),
        };
      });

      /**
       * The host with this id, or `undefined` once it is released. EC2 keeps
       * listing released hosts for a while, and rejects an unknown id as
       * malformed.
       */
      const findHost = (hostId: string) =>
        ec2.describeHosts({ HostIds: [hostId] }).pipe(
          Effect.map((page) =>
            page.Hosts?.find((host) => host.HostId === hostId && !isReleased(host.State)),
          ),
          Effect.catchTag("InvalidHostID.Malformed", () => Effect.undefined),
        );

      /** Re-observe a just-allocated host until it is available. */
      const waitUntilAvailable = (hostId: string) =>
        findHost(hostId).pipe(
          Effect.flatMap((host) => {
            if (host?.State === "available" || host?.State === "under-assessment") {
              return Effect.succeed(host);
            }
            return Effect.fail(
              new DedicatedHostOperationFailed({
                message: `Dedicated host ${hostId} is ${host?.State ?? "not visible yet"}`,
                hostId,
                code: host?.State,
              }),
            );
          }),
          Effect.retry({
            while: (error) =>
              error._tag === "DedicatedHostOperationFailed" && error.code !== "permanent-failure",
            ...settle,
          }),
        );

      /** Fail with the first item EC2 reports as unsuccessful. */
      const checkItems = (
        operation: string,
        result: { Unsuccessful?: ec2.UnsuccessfulItem[] | undefined },
      ) => {
        const failed = result.Unsuccessful?.[0];
        return failed
          ? Effect.fail(
              new DedicatedHostOperationFailed({
                message: `${operation} failed for ${failed.ResourceId}: ${failed.Error?.Message ?? failed.Error?.Code}`,
                hostId: failed.ResourceId,
                code: failed.Error?.Code,
              }),
            )
          : Effect.void;
      };

      return {
        stables: ["hostId", "hostArn"],

        list: () =>
          ec2.describeHosts.items({}).pipe(
            Stream.filter((host) => host.HostId !== undefined && !isReleased(host.State)),
            Stream.mapEffect(toAttributes),
            Stream.runCollect,
            Effect.map((chunk) => Array.from(chunk)),
          ),

        diff: Effect.fn(function* ({ news, olds }) {
          if (!isResolved(news)) return;
          if (
            olds.availabilityZone !== news.availabilityZone ||
            olds.availabilityZoneId !== news.availabilityZoneId ||
            olds.instanceType !== news.instanceType ||
            olds.instanceFamily !== news.instanceFamily ||
            olds.outpostArn !== news.outpostArn
          ) {
            return { action: "replace" } as const;
          }
        }),

        lookup: Effect.fn(function* (props) {
          const found =
            "hostId" in props
              ? yield* findHost(props.hostId).pipe(Effect.map((host) => (host ? [host] : [])))
              : Array.from(
                  yield* ec2.describeHosts
                    .items({ Filter: [nameTagFilter(props.name)] })
                    .pipe(Stream.runCollect),
                ).filter((host) => !isReleased(host.State));
          const match = yield* single(
            "AWS.EC2.DedicatedHost",
            "hostId" in props ? props.hostId : `Name=${props.name}`,
            found,
            (host) => host.HostId,
          );
          return match?.HostId ? yield* toAttributes(match) : undefined;
        }),

        read: Effect.fn(function* ({ id, output }) {
          if (!output?.hostId) return undefined;
          const host = yield* findHost(output.hostId);
          if (host === undefined) return undefined;
          const attrs = yield* toAttributes(host);
          return (yield* hasAlchemyTags(id, attrs.tags)) ? attrs : Unowned(attrs);
        }),

        reconcile: Effect.fn(function* ({ id, instanceId, news, output, session }) {
          const desiredTags = { ...news.tags, ...(yield* createInternalTags(id)) };

          // Observe — the cached id, when that host is still allocated.
          let host = output?.hostId ? yield* findHost(output.hostId) : undefined;

          // Ensure — allocate the host when it is missing. The client token is
          // this generation, so an allocation retried after a lost reply
          // returns the host the first call allocated.
          if (host === undefined) {
            const allocated = yield* ec2.allocateHosts({
              AvailabilityZone: news.availabilityZone,
              AvailabilityZoneId: news.availabilityZoneId,
              InstanceType: news.instanceType,
              InstanceFamily: news.instanceFamily,
              AutoPlacement: news.autoPlacement,
              HostRecovery: news.hostRecovery,
              HostMaintenance: news.hostMaintenance,
              OutpostArn: news.outpostArn,
              Quantity: 1,
              ClientToken: instanceId,
              TagSpecifications: [
                { ResourceType: "dedicated-host", Tags: createTagsList(desiredTags) },
              ],
            });
            const hostId = allocated.HostIds?.[0];
            if (hostId === undefined) {
              return yield* new DedicatedHostOperationFailed({
                message: "AllocateHosts returned no host",
                hostId: undefined,
                code: undefined,
              });
            }
            yield* session.note(`Dedicated host allocated: ${hostId}`);
            host = yield* waitUntilAvailable(hostId);
          }

          const hostId = host.HostId!;

          // Sync settings — observed against desired; an unset prop keeps
          // whatever the host has.
          const changes = {
            AutoPlacement:
              news.autoPlacement !== undefined && news.autoPlacement !== host.AutoPlacement
                ? news.autoPlacement
                : undefined,
            HostRecovery:
              news.hostRecovery !== undefined && news.hostRecovery !== host.HostRecovery
                ? news.hostRecovery
                : undefined,
            HostMaintenance:
              news.hostMaintenance !== undefined && news.hostMaintenance !== host.HostMaintenance
                ? news.hostMaintenance
                : undefined,
          };
          if (Object.values(changes).some((value) => value !== undefined)) {
            yield* checkItems(
              "ModifyHosts",
              yield* ec2.modifyHosts({ HostIds: [hostId], ...changes }),
            );
          }

          // Sync tags — observed cloud tags against desired.
          yield* syncEc2Tags(hostId, tagListRecord(host.Tags), desiredTags);

          return yield* toAttributes(yield* waitUntilAvailable(hostId));
        }),

        delete: Effect.fn(function* ({ output, session }) {
          const hostId = output.hostId;
          const host = yield* findHost(hostId);
          if (host === undefined) return;
          yield* session.note(`Releasing dedicated host: ${hostId}`);
          // Instances removed just before may still be shutting down on it.
          yield* ec2.releaseHosts({ HostIds: [hostId] }).pipe(
            Effect.flatMap((result) => checkItems("ReleaseHosts", result)),
            Effect.retry({
              while: (error) => error._tag === "DedicatedHostOperationFailed",
              ...settle,
            }),
          );
        }),
      };
    }),
  );
