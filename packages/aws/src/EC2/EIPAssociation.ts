import * as ec2 from "@distilled.cloud/aws/ec2";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import type { Providers } from "../Providers.ts";
import type { AllocationId } from "./EIP.ts";
import type { InstanceId } from "./Instance.ts";

/**
 * The Elastic IP is already in use by something this resource didn't
 * associate it with. Set `allowReassociation` to move it.
 */
export class EIPAlreadyAssociated extends Data.TaggedError("EIPAlreadyAssociated")<{
  readonly allocationId: string;
  readonly associationId: string;
  readonly message: string;
}> {}

export class EIPAssociationNotFound extends Data.TaggedError("EIPAssociationNotFound")<{
  readonly allocationId: string;
  readonly message: string;
}> {}

export interface EIPAssociationProps {
  /**
   * The allocation ID of the Elastic IP. Changing it replaces the
   * association.
   */
  allocationId: AllocationId;

  /**
   * The instance that gets the address, on its primary network interface.
   * Changing it moves the address in place. The instance must be running.
   */
  instanceId: InstanceId;

  /**
   * Take the address over when something else is using it. Off, that fails
   * with `EIPAlreadyAssociated`. An address this resource associated itself
   * always moves.
   * @default false
   */
  allowReassociation?: boolean;
}

export interface EIPAssociation extends Resource<
  "AWS.EC2.EIPAssociation",
  EIPAssociationProps,
  {
    /**
     * The ID of the association. It changes when the address moves.
     */
    associationId: string;

    /**
     * The allocation ID of the Elastic IP.
     */
    allocationId: AllocationId;

    /**
     * The instance that has the address.
     */
    instanceId: InstanceId;

    /**
     * The Elastic IP address.
     */
    publicIp: string;
  },
  never,
  Providers
> {}

/**
 * Gives an EC2 {@link Instance} an {@link EIP}, so it keeps one public address
 * when it is stopped, resized or replaced. The address the instance was
 * launched with, if any, is released.
 *
 * ### Giving an instance a fixed address
 * **Example:** Associate an Elastic IP with an instance
 * ```typescript
 * const eip = yield* AWS.EC2.EIP("Address");
 *
 * const association = yield* AWS.EC2.EIPAssociation("AddressAssociation", {
 *   allocationId: eip.allocationId,
 *   instanceId: instance.instanceId,
 * });
 * ```
 *
 * Point DNS at `eip.publicIp`. When the instance is replaced, the address
 * moves to the new one and the records stay as they are.
 *
 * ### Taking an address over
 * **Example:** Move an address something else is using
 * ```typescript
 * const association = yield* AWS.EC2.EIPAssociation("AddressAssociation", {
 *   allocationId: "eipalloc-0abcdef1234567890",
 *   instanceId: instance.instanceId,
 *   allowReassociation: true,
 * });
 * ```
 *
 * @resource
 */
export const EIPAssociation = Resource<EIPAssociation>("AWS.EC2.EIPAssociation");

const findAddress = (allocationId: string) =>
  ec2.describeAddresses({ AllocationIds: [allocationId] }).pipe(
    Effect.map((result) => result.Addresses?.[0]),
    Effect.catchTag("InvalidAllocationID.NotFound", () => Effect.undefined),
  );

export const EIPAssociationProvider = () =>
  Provider.succeed(EIPAssociation, {
    stables: ["allocationId", "publicIp"],

    diff: Effect.fn(function* ({ news, olds }) {
      if (!isResolved(news)) return;
      if (olds.allocationId !== news.allocationId) {
        return { action: "replace" } as const;
      }
    }),

    // The association is embedded in the address. One with another instance
    // isn't this resource's, so it reads as missing.
    read: Effect.fn(function* ({ olds, output }) {
      const allocationId = output?.allocationId ?? olds?.allocationId;
      const instanceId = output?.instanceId ?? olds?.instanceId;
      if (allocationId === undefined || instanceId === undefined) return undefined;
      const address = yield* findAddress(allocationId);
      if (address?.AssociationId === undefined || address.InstanceId !== instanceId) {
        return undefined;
      }
      return {
        associationId: address.AssociationId,
        allocationId,
        instanceId,
        publicIp: address.PublicIp!,
      };
    }),

    reconcile: Effect.fn(function* ({ news, output, session }) {
      const { allocationId, instanceId } = news;

      // Observe.
      const address = yield* findAddress(allocationId);
      if (address === undefined) {
        return yield* new EIPAssociationNotFound({
          allocationId,
          message: `Elastic IP ${allocationId} doesn't exist`,
        });
      }
      const current = address.AssociationId;
      if (current !== undefined && address.InstanceId === instanceId) {
        return { associationId: current, allocationId, instanceId, publicIp: address.PublicIp! };
      }

      // Ensure. Only an address this resource associated, or one the user said
      // it may take, moves off what is using it.
      const mayMove = news.allowReassociation === true || current === output?.associationId;
      if (current !== undefined && !mayMove) {
        return yield* new EIPAlreadyAssociated({
          allocationId,
          associationId: current,
          message: `Elastic IP ${address.PublicIp} is already associated with ${address.InstanceId ?? address.NetworkInterfaceId}. Set allowReassociation to move it to ${instanceId}.`,
        });
      }
      const { AssociationId } = yield* ec2.associateAddress({
        AllocationId: allocationId,
        InstanceId: instanceId,
        AllowReassociation: current !== undefined,
      });
      yield* session.note(`${address.PublicIp} associated with ${instanceId}`);
      return {
        associationId: AssociationId!,
        allocationId,
        instanceId,
        publicIp: address.PublicIp!,
      };
    }),

    // Associations are embedded in addresses, and go with them.
    list: () => Effect.succeed([]),

    // By association ID, so an address that has since moved stays where it is.
    delete: Effect.fn(function* ({ output, session }) {
      yield* ec2
        .disassociateAddress({ AssociationId: output.associationId })
        .pipe(Effect.catchTag("InvalidAssociationID.NotFound", () => Effect.void));
      yield* session.note(`${output.publicIp} disassociated from ${output.instanceId}`);
    }),
  });
