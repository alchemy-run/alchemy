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

export type SecondaryNetworkAclAssociationId = string;

export interface SecondaryNetworkAclAssociationProps {
  /**
   * The secondary network ACL to apply. It must be in the same secondary
   * network as the subnet, with the address family of the subnet's CIDR
   * block. Changing it replaces the association, deleting the old one first.
   */
  secondaryNetworkAclId: string;

  /**
   * The secondary subnet to apply the ACL to. Changing it replaces the
   * association.
   */
  secondarySubnetId: string;

  /**
   * Tags to assign to the association. Merged with the alchemy ownership tags
   * (`alchemy::stack`, `alchemy::stage`, `alchemy::id`).
   */
  tags?: Record<string, string>;
}

export interface SecondaryNetworkAclAssociation extends Resource<
  "AWS.EC2.SecondaryNetworkAclAssociation",
  SecondaryNetworkAclAssociationProps,
  {
    /**
     * The ID of the association.
     */
    secondaryNetworkAclAssociationId: SecondaryNetworkAclAssociationId;

    /**
     * The Amazon Resource Name (ARN) of the association.
     */
    secondaryNetworkAclAssociationArn: string | undefined;

    /**
     * The associated secondary network ACL.
     */
    secondaryNetworkAclId: string;

    /**
     * The associated secondary subnet.
     */
    secondarySubnetId: string;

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
    state: ec2.SecondaryNetworkAclAssociationState | undefined;

    /**
     * Tags on the association, as observed.
     */
    tags: Record<string, string>;
  },
  never,
  Providers
> {}

/**
 * Applies a {@link SecondaryNetworkAcl} to a secondary subnet of a
 * `virtual-edge` secondary network.
 *
 * A secondary subnet with no secondary network ACL denies all inbound and
 * outbound traffic, so every secondary subnet that should carry traffic needs
 * one. Destroying the association returns the subnet to denying everything.
 *
 * EC2 has no call to move an association, so changing either id replaces it.
 * Pointing the same subnet at another ACL deletes the old association first,
 * which denies the subnet's traffic until the new one is created.
 *
 * Virtual edge networks are part of Amazon EC2 at the edge, a gated preview
 * offered at select edge locations. In an account or Region without access,
 * EC2 rejects every call with `UnsupportedOperation` or `InvalidAction`.
 *
 * ### Associating a subnet
 * **Example:** Apply an ACL to an edge subnet
 * ```typescript
 * const acl = yield* AWS.EC2.SecondaryNetworkAcl("EdgeAcl", {
 *   secondaryNetworkId: edge.secondaryNetworkId,
 *   entries,
 * });
 *
 * yield* AWS.EC2.SecondaryNetworkAclAssociation("EdgeSubnetAcl", {
 *   secondaryNetworkAclId: acl.secondaryNetworkAclId,
 *   secondarySubnetId: edgeSubnet.secondarySubnetId,
 * });
 * ```
 *
 * @resource
 */
export const SecondaryNetworkAclAssociation = Resource<SecondaryNetworkAclAssociation>(
  "AWS.EC2.SecondaryNetworkAclAssociation",
);

const toAttributes = (association: ec2.SecondaryNetworkAclAssociation) => ({
  secondaryNetworkAclAssociationId: association.SecondaryNetworkAclAssociationId!,
  secondaryNetworkAclAssociationArn: association.SecondaryNetworkAclAssociationArn,
  secondaryNetworkAclId: association.SecondaryNetworkAclId!,
  secondarySubnetId: association.SecondarySubnetId!,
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
  ec2.describeSecondaryNetworkAclAssociations
    .items({
      Filters: [{ Name: "secondary-network-acl-association-id", Values: [associationId] }],
    })
    .pipe(
      Stream.filter((association) => association.State !== "delete-complete"),
      Stream.runHead,
      Effect.map(Option.getOrUndefined),
    );

export const SecondaryNetworkAclAssociationProvider = () =>
  Provider.effect(
    SecondaryNetworkAclAssociation,
    Effect.gen(function* () {
      return {
        stables: [
          "secondaryNetworkAclAssociationId",
          "secondaryNetworkAclAssociationArn",
          "ownerId",
        ],

        list: () =>
          ec2.describeSecondaryNetworkAclAssociations.items({}).pipe(
            Stream.filter(
              (association) =>
                association.SecondaryNetworkAclAssociationId !== undefined &&
                association.SecondaryNetworkAclId !== undefined &&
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
          if (olds.secondarySubnetId !== news.secondarySubnetId) {
            return { action: "replace" } as const;
          }
          if (olds.secondaryNetworkAclId !== news.secondaryNetworkAclId) {
            // A subnet holds one ACL association, so the replacement can't be
            // created beside the association it replaces.
            return { action: "replace", deleteFirst: true } as const;
          }
        }),

        read: Effect.fn(function* ({ id, output }) {
          if (!output?.secondaryNetworkAclAssociationId) return undefined;
          const association = yield* findAssociation(output.secondaryNetworkAclAssociationId);
          if (association === undefined || isDeleted(association.State)) return undefined;
          const attrs = toAttributes(association);
          return (yield* hasAlchemyTags(id, attrs.tags)) ? attrs : Unowned(attrs);
        }),

        reconcile: Effect.fn(function* ({ id, news, output, session }) {
          const desiredTags = { ...news.tags, ...(yield* createInternalTags(id)) };

          // Observe — the cached id, when the association behind it still exists.
          let association = output?.secondaryNetworkAclAssociationId
            ? yield* findAssociation(output.secondaryNetworkAclAssociationId)
            : undefined;
          if (association !== undefined && isDeleted(association.State)) association = undefined;

          // Ensure — create the association when it is missing.
          if (association === undefined) {
            const created = yield* ec2.createSecondaryNetworkAclAssociation({
              SecondaryNetworkAclId: news.secondaryNetworkAclId,
              SecondarySubnetId: news.secondarySubnetId,
              TagSpecifications: [
                {
                  ResourceType: "secondary-network-acl-association",
                  Tags: createTagsList(desiredTags),
                },
              ],
            });
            const createdId =
              created.SecondaryNetworkAclAssociation!.SecondaryNetworkAclAssociationId!;
            yield* session.note(`Secondary network ACL associated: ${createdId}`);
            association = yield* waitUntilReady(
              `secondary network ACL association ${createdId}`,
              findAssociation(createdId),
            );
          }

          const associationId = association.SecondaryNetworkAclAssociationId!;

          // Sync tags — observed cloud tags against desired. The ACL and
          // subnet have no update call; `diff` replaces.
          yield* syncEc2Tags(associationId, tagListRecord(association.Tags), desiredTags);

          const final = yield* waitUntilReady(
            `secondary network ACL association ${associationId}`,
            findAssociation(associationId),
          );
          return toAttributes(final);
        }),

        delete: Effect.fn(function* ({ output, session }) {
          const associationId = output.secondaryNetworkAclAssociationId;
          const association = yield* findAssociation(associationId);
          if (association === undefined) return;
          if (!isDeleted(association.State)) {
            yield* session.note(`Deleting secondary network ACL association: ${associationId}`);
            yield* ec2.deleteSecondaryNetworkAclAssociation({
              SecondaryNetworkAclAssociationId: associationId,
            });
          }
          yield* waitUntilGone(
            `secondary network ACL association ${associationId}`,
            findAssociation(associationId),
          );
        }),
      };
    }),
  );
