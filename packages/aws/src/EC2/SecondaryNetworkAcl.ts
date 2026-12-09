import * as ec2 from "@distilled.cloud/aws/ec2";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { createInternalTags, createTagsList, hasAlchemyTags } from "alchemy/Tags";
import * as Data from "effect/Data";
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
} from "../internal/VirtualEdge.ts";
import type { Providers } from "../Providers.ts";

export type SecondaryNetworkAclId = string;

/**
 * Two entries in `entries` share a direction and rule number.
 */
export class SecondaryNetworkAclDuplicateEntry extends Data.TaggedError(
  "SecondaryNetworkAclDuplicateEntry",
)<{
  readonly message: string;
  readonly direction: string;
  readonly ruleNumber: number;
}> {}

/**
 * One numbered rule of a {@link SecondaryNetworkAcl}. An entry is identified
 * by its `direction` and `ruleNumber`.
 */
export interface SecondaryNetworkAclEntry {
  /**
   * The rule number, from 1 to 32766. Entries of one direction are evaluated
   * in ascending order, and the first match decides. Traffic that matches no
   * entry is denied.
   */
  ruleNumber: number;

  /**
   * Whether the entry applies to traffic entering (`ingress`) or leaving
   * (`egress`) the associated secondary subnets.
   */
  direction: "ingress" | "egress";

  /**
   * Whether matching traffic is allowed or denied.
   */
  action: "allow" | "deny";

  /**
   * The protocol number: `-1` for all protocols, or a number from 0 to 255
   * (`6` TCP, `17` UDP, `1` ICMP, `58` ICMPv6).
   */
  protocol: number;

  /**
   * The IPv4 CIDR block the entry matches. Set this or `ipv6CidrBlock`, in the
   * ACL's address family.
   */
  ipv4CidrBlock?: string;

  /**
   * The IPv6 CIDR block the entry matches. Set this or `ipv4CidrBlock`, in the
   * ACL's address family.
   */
  ipv6CidrBlock?: string;

  /**
   * The ports the entry matches. Required for TCP (`6`) and UDP (`17`), and
   * not accepted for any other protocol.
   */
  portRange?: {
    /** The first port, from 0 to 65535. */
    from: number;
    /** The last port, from 0 to 65535. */
    to: number;
  };

  /**
   * The ICMP type and code the entry matches. Required for ICMP (`1`) and
   * ICMPv6 (`58`), and not accepted for any other protocol.
   */
  icmpTypeCode?: {
    /** The ICMP type, or `-1` for all types. */
    type: number;
    /** The ICMP code, or `-1` for all codes of the type. */
    code: number;
  };
}

export interface SecondaryNetworkAclProps {
  /**
   * The secondary network to create the ACL in. Its network type must be
   * `virtual-edge`. Changing it replaces the ACL.
   */
  secondaryNetworkId: string;

  /**
   * The address family the ACL filters. It must match the CIDR block of the
   * secondary subnets it is associated with. Changing it replaces the ACL.
   * @default "ipv4"
   */
  addressType?: "ipv4" | "ipv6";

  /**
   * The ACL's rules. They are converged in place: entries missing from the
   * list are deleted, new ones created, and a changed entry is deleted and
   * created again under the same rule number.
   * @default []
   */
  entries?: SecondaryNetworkAclEntry[];

  /**
   * Tags to assign to the ACL. Merged with the alchemy ownership tags
   * (`alchemy::stack`, `alchemy::stage`, `alchemy::id`).
   */
  tags?: Record<string, string>;
}

export interface SecondaryNetworkAcl extends Resource<
  "AWS.EC2.SecondaryNetworkAcl",
  SecondaryNetworkAclProps,
  {
    /**
     * The ID of the secondary network ACL.
     */
    secondaryNetworkAclId: SecondaryNetworkAclId;

    /**
     * The Amazon Resource Name (ARN) of the ACL.
     */
    secondaryNetworkAclArn: string | undefined;

    /**
     * The secondary network that contains the ACL.
     */
    secondaryNetworkId: string;

    /**
     * The address family the ACL filters.
     */
    addressType: ec2.SecondaryNetworkAclAddressType | undefined;

    /**
     * The ID of the AWS account that owns the ACL.
     */
    ownerId: string | undefined;

    /**
     * The Availability Zone of the ACL.
     */
    availabilityZone: string | undefined;

    /**
     * The ID of the Availability Zone of the ACL.
     */
    availabilityZoneId: string | undefined;

    /**
     * The state of the ACL.
     */
    state: ec2.SecondaryNetworkAclState | undefined;

    /**
     * The ACL's entries, as observed, ordered by direction and rule number.
     */
    entries: SecondaryNetworkAclEntry[];

    /**
     * Tags on the ACL, as observed.
     */
    tags: Record<string, string>;
  },
  never,
  Providers,
  SecondaryNetworkAclLookup
> {}

/**
 * Props for {@link SecondaryNetworkAcl.lookup}: find a secondary network ACL
 * this stack doesn't manage, in the ambient account and region.
 */
export type SecondaryNetworkAclLookup =
  | {
      /** The ACL's id. */
      secondaryNetworkAclId: string;
    }
  | {
      /** The value of its `Name` tag; fails when several match. */
      name: string;
    };

/**
 * A secondary network ACL is a stateless firewall for the secondary subnets
 * of a `virtual-edge` secondary network: an ordered list of numbered allow
 * and deny entries, evaluated separately for inbound and outbound traffic.
 * It doesn't filter traffic between instances in the same secondary subnet.
 *
 * A VPC's network ACLs don't apply to a virtual edge network, and a secondary
 * subnet with no secondary network ACL **denies all traffic**. Associate one
 * with every secondary subnet that should carry traffic, using
 * {@link SecondaryNetworkAclAssociation}.
 *
 * The ACL owns its entries, so they are a prop rather than separate
 * resources. Entries and tags update in place; changing `secondaryNetworkId`
 * or `addressType` replaces the ACL.
 *
 * Virtual edge networks are part of Amazon EC2 at the edge, a gated preview
 * offered at select edge locations. In an account or Region without access,
 * EC2 rejects every call with `UnsupportedOperation` or `InvalidAction`.
 *
 * ### Creating an ACL
 * **Example:** Allow HTTPS in and all traffic out
 * ```typescript
 * const acl = yield* AWS.EC2.SecondaryNetworkAcl("EdgeAcl", {
 *   secondaryNetworkId: edge.secondaryNetworkId,
 *   entries: [
 *     {
 *       ruleNumber: 100,
 *       direction: "ingress",
 *       action: "allow",
 *       protocol: 6,
 *       ipv4CidrBlock: "0.0.0.0/0",
 *       portRange: { from: 443, to: 443 },
 *     },
 *     {
 *       ruleNumber: 100,
 *       direction: "egress",
 *       action: "allow",
 *       protocol: -1,
 *       ipv4CidrBlock: "0.0.0.0/0",
 *     },
 *   ],
 * });
 * ```
 * Entries are stateless: return traffic needs its own entry, which is why
 * the egress entry above allows everything out.
 *
 * **Example:** An IPv6 ACL that allows ICMPv6
 * ```typescript
 * const acl = yield* AWS.EC2.SecondaryNetworkAcl("EdgeAclV6", {
 *   secondaryNetworkId: edge.secondaryNetworkId,
 *   addressType: "ipv6",
 *   entries: [
 *     {
 *       ruleNumber: 100,
 *       direction: "ingress",
 *       action: "allow",
 *       protocol: 58,
 *       ipv6CidrBlock: "::/0",
 *       icmpTypeCode: { type: -1, code: -1 },
 *     },
 *   ],
 * });
 * ```
 *
 * ### Applying an ACL to a subnet
 * **Example:** ACL and association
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
 * ### Looking up an existing ACL
 * `SecondaryNetworkAcl.lookup` references an ACL Alchemy doesn't manage,
 * found by its id or its `Name` tag. It is read during plan/deploy and never
 * created, updated or deleted. A lookup by `name` fails with
 * `AmbiguousLookupError` when several match.
 *
 * **Example:** Associate an existing ACL with a subnet
 * ```typescript
 * const acl = AWS.EC2.SecondaryNetworkAcl.lookup({ name: "edge-acl" });
 *
 * yield* AWS.EC2.SecondaryNetworkAclAssociation("EdgeSubnetAcl", {
 *   secondaryNetworkAclId: acl.secondaryNetworkAclId,
 *   secondarySubnetId: edgeSubnet.secondarySubnetId,
 * });
 * ```
 *
 * @resource
 */
export const SecondaryNetworkAcl = Resource<SecondaryNetworkAcl>("AWS.EC2.SecondaryNetworkAcl");

const entryKey = (entry: { direction: string; ruleNumber: number }) =>
  `${entry.direction}:${entry.ruleNumber}`;

/**
 * An entry with only the fields EC2 keeps for its protocol, so a desired
 * entry and an observed one compare equal when they mean the same rule.
 */
const normalizeEntry = (entry: SecondaryNetworkAclEntry): SecondaryNetworkAclEntry => {
  const ports = entry.protocol === 6 || entry.protocol === 17;
  const icmp = entry.protocol === 1 || entry.protocol === 58;
  return {
    ruleNumber: entry.ruleNumber,
    direction: entry.direction,
    action: entry.action,
    protocol: entry.protocol,
    ...(entry.ipv4CidrBlock !== undefined && { ipv4CidrBlock: entry.ipv4CidrBlock }),
    ...(entry.ipv6CidrBlock !== undefined && { ipv6CidrBlock: entry.ipv6CidrBlock }),
    ...(ports &&
      entry.portRange !== undefined && {
        portRange: { from: entry.portRange.from, to: entry.portRange.to },
      }),
    ...(icmp &&
      entry.icmpTypeCode !== undefined && {
        icmpTypeCode: { type: entry.icmpTypeCode.type, code: entry.icmpTypeCode.code },
      }),
  };
};

const sameEntry = (a: SecondaryNetworkAclEntry, b: SecondaryNetworkAclEntry) =>
  JSON.stringify(normalizeEntry(a)) === JSON.stringify(normalizeEntry(b));

const byDirectionAndRule = (a: SecondaryNetworkAclEntry, b: SecondaryNetworkAclEntry) =>
  a.direction === b.direction ? a.ruleNumber - b.ruleNumber : a.direction === "ingress" ? -1 : 1;

/** An observed entry in the prop's shape, or `undefined` for a rule outside 1–32766. */
const fromObserved = (
  entry: ec2.SecondaryNetworkAclEntry,
): SecondaryNetworkAclEntry | undefined => {
  if (
    entry.RuleNumber === undefined ||
    entry.RuleNumber < 1 ||
    entry.RuleNumber > 32766 ||
    entry.Direction === undefined ||
    entry.Action === undefined ||
    entry.Protocol === undefined
  ) {
    return undefined;
  }
  return normalizeEntry({
    ruleNumber: entry.RuleNumber,
    direction: entry.Direction as SecondaryNetworkAclEntry["direction"],
    action: entry.Action as SecondaryNetworkAclEntry["action"],
    protocol: entry.Protocol,
    ipv4CidrBlock: entry.Ipv4CidrBlock,
    ipv6CidrBlock: entry.Ipv6CidrBlock,
    portRange:
      entry.PortRange?.From !== undefined && entry.PortRange.To !== undefined
        ? { from: entry.PortRange.From, to: entry.PortRange.To }
        : undefined,
    icmpTypeCode:
      entry.IcmpTypeCode?.Type !== undefined && entry.IcmpTypeCode.Code !== undefined
        ? { type: entry.IcmpTypeCode.Type, code: entry.IcmpTypeCode.Code }
        : undefined,
  });
};

const toEntryRequest = (entry: SecondaryNetworkAclEntry): ec2.SecondaryNetworkAclEntryRequest => ({
  RuleNumber: entry.ruleNumber,
  Direction: entry.direction,
  Action: entry.action,
  Protocol: entry.protocol,
  Ipv4CidrBlock: entry.ipv4CidrBlock,
  Ipv6CidrBlock: entry.ipv6CidrBlock,
  PortRange: entry.portRange && { From: entry.portRange.from, To: entry.portRange.to },
  IcmpTypeCode: entry.icmpTypeCode && {
    Type: entry.icmpTypeCode.type,
    Code: entry.icmpTypeCode.code,
  },
});

/**
 * The ACL with this id, or `undefined` once it is gone. Observed through a
 * filter so a missing id is an empty page, not an error.
 */
const findAcl = (secondaryNetworkAclId: string) =>
  ec2.describeSecondaryNetworkAcls
    .items({
      Filters: [{ Name: "secondary-network-acl-id", Values: [secondaryNetworkAclId] }],
    })
    .pipe(
      Stream.filter((acl) => acl.State !== "delete-complete"),
      Stream.runHead,
      Effect.map(Option.getOrUndefined),
    );

/** The ACL's entries, as observed. */
const observeEntries = (secondaryNetworkAclId: string) =>
  ec2.describeSecondaryNetworkAclEntries
    .items({
      Filters: [{ Name: "secondary-network-acl-id", Values: [secondaryNetworkAclId] }],
    })
    .pipe(
      Stream.runCollect,
      Effect.map((chunk) =>
        Array.from(chunk)
          .map(fromObserved)
          .filter((entry): entry is SecondaryNetworkAclEntry => entry !== undefined)
          .sort(byDirectionAndRule),
      ),
    );

const toAttributes = (acl: ec2.SecondaryNetworkAcl, entries: SecondaryNetworkAclEntry[]) => ({
  secondaryNetworkAclId: acl.SecondaryNetworkAclId!,
  secondaryNetworkAclArn: acl.SecondaryNetworkAclArn,
  secondaryNetworkId: acl.SecondaryNetworkId!,
  addressType: acl.AddressType,
  ownerId: acl.OwnerId,
  availabilityZone: acl.AvailabilityZone,
  availabilityZoneId: acl.AvailabilityZoneId,
  state: acl.State,
  entries,
  tags: tagListRecord(acl.Tags),
});

export const SecondaryNetworkAclProvider = () =>
  Provider.effect(
    SecondaryNetworkAcl,
    Effect.gen(function* () {
      const attributesOf = Effect.fn(function* (acl: ec2.SecondaryNetworkAcl) {
        return toAttributes(acl, yield* observeEntries(acl.SecondaryNetworkAclId!));
      });

      return {
        stables: ["secondaryNetworkAclId", "secondaryNetworkAclArn", "ownerId"],

        list: () =>
          ec2.describeSecondaryNetworkAcls.items({}).pipe(
            Stream.filter(
              (acl) =>
                acl.SecondaryNetworkAclId !== undefined &&
                acl.SecondaryNetworkId !== undefined &&
                !isDeleted(acl.State),
            ),
            Stream.mapEffect(attributesOf),
            Stream.runCollect,
            Effect.map((chunk) => Array.from(chunk)),
            Effect.catchTag(VIRTUAL_EDGE_UNAVAILABLE, () => Effect.succeed([])),
          ),

        diff: Effect.fn(function* ({ news, olds }) {
          if (!isResolved(news)) return;
          if (
            olds.secondaryNetworkId !== news.secondaryNetworkId ||
            (olds.addressType ?? "ipv4") !== (news.addressType ?? "ipv4")
          ) {
            return { action: "replace" } as const;
          }
        }),

        lookup: Effect.fn(function* (props) {
          const found = yield* ec2.describeSecondaryNetworkAcls
            .items({
              Filters: [
                "secondaryNetworkAclId" in props
                  ? { Name: "secondary-network-acl-id", Values: [props.secondaryNetworkAclId] }
                  : nameTagFilter(props.name),
              ],
            })
            .pipe(
              Stream.filter((acl) => !isDeleted(acl.State)),
              Stream.runCollect,
            );
          const match = yield* single(
            "AWS.EC2.SecondaryNetworkAcl",
            "secondaryNetworkAclId" in props ? props.secondaryNetworkAclId : `Name=${props.name}`,
            Array.from(found),
            (acl) => acl.SecondaryNetworkAclId,
          );
          if (!match?.SecondaryNetworkAclId || !match.SecondaryNetworkId) return undefined;
          return yield* attributesOf(match);
        }),

        read: Effect.fn(function* ({ id, output }) {
          if (!output?.secondaryNetworkAclId) return undefined;
          const acl = yield* findAcl(output.secondaryNetworkAclId);
          if (acl === undefined || isDeleted(acl.State)) return undefined;
          const attrs = yield* attributesOf(acl);
          return (yield* hasAlchemyTags(id, attrs.tags)) ? attrs : Unowned(attrs);
        }),

        reconcile: Effect.fn(function* ({ id, news, output, session }) {
          const desiredTags = { ...news.tags, ...(yield* createInternalTags(id)) };

          // Validate — each direction and rule number names one entry.
          const desiredEntries = new Map<string, SecondaryNetworkAclEntry>();
          for (const entry of news.entries ?? []) {
            const key = entryKey(entry);
            if (desiredEntries.has(key)) {
              return yield* new SecondaryNetworkAclDuplicateEntry({
                message: `Secondary network ACL ${id} has two ${entry.direction} entries numbered ${entry.ruleNumber}`,
                direction: entry.direction,
                ruleNumber: entry.ruleNumber,
              });
            }
            desiredEntries.set(key, normalizeEntry(entry));
          }

          // Observe — the cached id, when the ACL behind it still exists.
          let acl = output?.secondaryNetworkAclId
            ? yield* findAcl(output.secondaryNetworkAclId)
            : undefined;
          if (acl !== undefined && isDeleted(acl.State)) acl = undefined;

          // Ensure — create the ACL when it is missing.
          if (acl === undefined) {
            const created = yield* ec2.createSecondaryNetworkAcl({
              SecondaryNetworkId: news.secondaryNetworkId,
              AddressType: news.addressType ?? "ipv4",
              TagSpecifications: [
                {
                  ResourceType: "secondary-network-acl",
                  Tags: createTagsList(desiredTags),
                },
              ],
            });
            const createdId = created.SecondaryNetworkAcl!.SecondaryNetworkAclId!;
            yield* session.note(`Secondary network ACL created: ${createdId}`);
            acl = yield* waitUntilReady(`secondary network ACL ${createdId}`, findAcl(createdId));
          }

          const aclId = acl.SecondaryNetworkAclId!;
          const settled = () => waitUntilReady(`secondary network ACL ${aclId}`, findAcl(aclId));

          // Sync entries — observed entries against desired. EC2 has no call
          // to change an entry, so a changed one is deleted and created again.
          const observed = yield* observeEntries(aclId);
          const stale = observed.filter((entry) => {
            const desired = desiredEntries.get(entryKey(entry));
            return desired === undefined || !sameEntry(desired, entry);
          });
          const observedByKey = new Map(observed.map((entry) => [entryKey(entry), entry]));
          const missing = Array.from(desiredEntries.values()).filter((entry) => {
            const current = observedByKey.get(entryKey(entry));
            return current === undefined || !sameEntry(current, entry);
          });
          if (stale.length > 0) {
            yield* session.note(`Deleting ${stale.length} secondary network ACL entries`);
            yield* ec2.deleteSecondaryNetworkAclEntries({
              SecondaryNetworkAclId: aclId,
              Entries: stale.map((entry) => ({
                Direction: entry.direction,
                RuleNumber: entry.ruleNumber,
              })),
            });
            yield* settled();
          }
          if (missing.length > 0) {
            yield* session.note(`Creating ${missing.length} secondary network ACL entries`);
            yield* ec2.createSecondaryNetworkAclEntries({
              SecondaryNetworkAclId: aclId,
              Entries: missing.map(toEntryRequest),
            });
            yield* settled();
          }

          // Sync tags — observed cloud tags against desired.
          yield* syncEc2Tags(aclId, tagListRecord(acl.Tags), desiredTags);

          return yield* attributesOf(yield* settled());
        }),

        delete: Effect.fn(function* ({ output, session }) {
          const aclId = output.secondaryNetworkAclId;
          const acl = yield* findAcl(aclId);
          if (acl === undefined) return;
          if (!isDeleted(acl.State)) {
            // Entries go with the ACL; associations are separate resources
            // the engine deletes first.
            yield* session.note(`Deleting secondary network ACL: ${aclId}`);
            yield* ec2.deleteSecondaryNetworkAcl({ SecondaryNetworkAclId: aclId });
          }
          yield* waitUntilGone(`secondary network ACL ${aclId}`, findAcl(aclId));
        }),
      };
    }),
  );
