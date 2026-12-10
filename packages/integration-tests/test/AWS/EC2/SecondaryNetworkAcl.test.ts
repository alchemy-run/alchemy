import * as AWS from "@alchemy.run/aws";
import {
  SecondaryNetworkAcl,
  SecondaryNetworkAclAssociation,
  type SecondaryNetworkAclEntry,
} from "@alchemy.run/aws/EC2";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as ec2 from "@distilled.cloud/aws/ec2";
import * as Provider from "alchemy/Provider";
import * as Cause from "effect/Cause";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";

const { test } = Test.make({ providers: AWS.providers() });

// Secondary network ACLs filter the secondary subnets of a `virtual-edge`
// secondary network, part of Amazon EC2 at the edge, a gated preview. Without
// access EC2 rejects every call: `UnsupportedOperation` ("The functionality
// you requested is not supported in this region.") in the Regions whose
// endpoint carries the API, and `InvalidAction` ("The action ... is not valid
// for this web service.") everywhere else.
//
// An enrolled account runs the full lifecycle with the same variables as
// VirtualEdge.test.ts:
//   AWS_TEST_VIRTUAL_EDGE_NETWORK=1
//   AWS_TEST_VIRTUAL_EDGE_SECONDARY_NETWORK_ID=sn-...   (type virtual-edge)
//   AWS_TEST_VIRTUAL_EDGE_SECONDARY_SUBNET_ID=ss-...    (IPv4, in that network)
const enrolled = !!process.env.AWS_TEST_VIRTUAL_EDGE_NETWORK;

/** A Region whose EC2 endpoint carries the secondary network ACL API. */
const previewRegion = "us-east-1";

const unavailable = ["InvalidAction", "UnsupportedOperation"];

const live = <A extends { State?: string }>(items: Iterable<A>) =>
  Array.from(items).filter(
    (item) => item.State !== "delete-complete" && item.State !== "delete-in-progress",
  );

const findAcls = (secondaryNetworkAclId: string) =>
  ec2.describeSecondaryNetworkAcls
    .items({ Filters: [{ Name: "secondary-network-acl-id", Values: [secondaryNetworkAclId] }] })
    .pipe(Stream.runCollect, Effect.map(live));

const findEntries = (secondaryNetworkAclId: string) =>
  ec2.describeSecondaryNetworkAclEntries
    .items({ Filters: [{ Name: "secondary-network-acl-id", Values: [secondaryNetworkAclId] }] })
    .pipe(
      Stream.runCollect,
      Effect.map((chunk) =>
        Array.from(chunk)
          .filter((entry) => entry.RuleNumber! >= 1 && entry.RuleNumber! <= 32766)
          .map(
            (entry) => `${entry.Direction}:${entry.RuleNumber}:${entry.Action}:${entry.Protocol}`,
          )
          .sort(),
      ),
    );

const findAssociations = (associationId: string) =>
  ec2.describeSecondaryNetworkAclAssociations
    .items({
      Filters: [{ Name: "secondary-network-acl-association-id", Values: [associationId] }],
    })
    .pipe(Stream.runCollect, Effect.map(live));

/** Re-describe until nothing is left, a bounded wait for deletes to settle. */
const waitUntilGone = <A, E, R>(observe: Effect.Effect<ReadonlyArray<A>, E, R>) =>
  observe.pipe(
    Effect.repeat({
      schedule: Schedule.spaced("3 seconds"),
      until: (items) => items.length === 0,
      times: 20,
    }),
  );

describe(
  "AWS.EC2.SecondaryNetworkAcl",
  { tags: ["provider:aws", "provider:aws:ec2", "live"] },
  () => {
    // Ungated typed-error probes: prove the distilled error unions carry the
    // entitlement tags the providers' `list` paths depend on.
    test.provider.skipIf(enrolled)(
      "every describe call fails with UnsupportedOperation without preview access",
      () =>
        Effect.gen(function* () {
          const region = previewRegion;
          const errors = yield* Effect.all([
            Effect.flip(ec2.describeSecondaryNetworkAcls({ region })),
            Effect.flip(ec2.describeSecondaryNetworkAclEntries({ region })),
            Effect.flip(ec2.describeSecondaryNetworkAclAssociations({ region })),
          ]);
          expect(errors.map((error) => error._tag)).toEqual(
            errors.map(() => "UnsupportedOperation"),
          );
        }),
      { timeout: 60_000 },
    );

    test.provider.skipIf(enrolled)(
      "creating an ACL in a missing secondary network fails with InvalidSecondaryNetworkId.NotFound",
      () =>
        Effect.gen(function* () {
          const error = yield* Effect.flip(
            ec2.createSecondaryNetworkAcl({
              region: previewRegion,
              DryRun: true,
              SecondaryNetworkId: "sn-00000000000000000",
              AddressType: "ipv4",
            }),
          );
          expect(error._tag).toBe("InvalidSecondaryNetworkId.NotFound");
        }),
      { timeout: 60_000 },
    );

    test.provider.skipIf(enrolled)(
      "list is empty and a deploy fails with the typed rejection without preview access",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();

          const listed = yield* Effect.all([
            Provider.findProvider(SecondaryNetworkAcl).pipe(
              Effect.flatMap((provider) => provider.list()),
            ),
            Provider.findProvider(SecondaryNetworkAclAssociation).pipe(
              Effect.flatMap((provider) => provider.list()),
            ),
          ]);
          expect(listed.map((items) => items.length)).toEqual([0, 0]);

          const exit = yield* Effect.exit(
            stack.deploy(
              Effect.gen(function* () {
                const acl = yield* SecondaryNetworkAcl("Acl", {
                  secondaryNetworkId: "sn-00000000000000000",
                });
                return { id: acl.secondaryNetworkAclId };
              }),
            ),
          );
          expect(Exit.isFailure(exit)).toBe(true);
          if (Exit.isFailure(exit)) {
            const pretty = Cause.pretty(exit.cause);
            expect(unavailable.some((tag) => pretty.includes(tag))).toBe(true);
          }

          yield* stack.destroy();
        }),
      { timeout: 120_000 },
    );

    test.provider.skipIf(!enrolled)(
      "entries update in place, a moved association and a new address type replace",
      (stack) =>
        Effect.gen(function* () {
          const secondaryNetworkId = yield* Config.String(
            "AWS_TEST_VIRTUAL_EDGE_SECONDARY_NETWORK_ID",
          );
          const secondarySubnetId = yield* Config.String(
            "AWS_TEST_VIRTUAL_EDGE_SECONDARY_SUBNET_ID",
          );

          yield* stack.destroy();

          const program = (props: {
            entries: SecondaryNetworkAclEntry[];
            tags: Record<string, string>;
            associateWith: "Acl" | "Spare";
            aclAddressType: "ipv4" | "ipv6";
          }) =>
            Effect.gen(function* () {
              const acl = yield* SecondaryNetworkAcl("Acl", {
                secondaryNetworkId,
                addressType: props.aclAddressType,
                entries: props.aclAddressType === "ipv4" ? props.entries : [],
                tags: props.tags,
              });
              const spare = yield* SecondaryNetworkAcl("Spare", {
                secondaryNetworkId,
                entries: props.entries,
              });
              const association = yield* SecondaryNetworkAclAssociation("Association", {
                secondaryNetworkAclId:
                  props.associateWith === "Acl"
                    ? acl.secondaryNetworkAclId
                    : spare.secondaryNetworkAclId,
                secondarySubnetId,
              });
              return {
                aclId: acl.secondaryNetworkAclId,
                spareId: spare.secondaryNetworkAclId,
                associationId: association.secondaryNetworkAclAssociationId,
                associatedAclId: association.secondaryNetworkAclId,
              };
            });

          const initial = {
            entries: [
              {
                ruleNumber: 100,
                direction: "ingress",
                action: "allow",
                protocol: 6,
                ipv4CidrBlock: "0.0.0.0/0",
                portRange: { from: 443, to: 443 },
              },
              {
                ruleNumber: 100,
                direction: "egress",
                action: "allow",
                protocol: -1,
                ipv4CidrBlock: "0.0.0.0/0",
              },
            ],
            tags: { purpose: "alchemy-test" },
            associateWith: "Acl",
            aclAddressType: "ipv4",
          } satisfies Parameters<typeof program>[0];
          const created = yield* stack.deploy(program(initial));

          // Out-of-band: the ACL, its entries and the association exist as deployed.
          const [acl] = yield* findAcls(created.aclId);
          expect(acl?.SecondaryNetworkId).toBe(secondaryNetworkId);
          expect(acl?.AddressType).toBe("ipv4");
          expect(acl?.Tags).toContainEqual({ Key: "purpose", Value: "alchemy-test" });
          expect(yield* findEntries(created.aclId)).toEqual([
            "egress:100:allow:-1",
            "ingress:100:allow:6",
          ]);
          const [association] = yield* findAssociations(created.associationId);
          expect(association?.SecondaryNetworkAclId).toBe(created.aclId);
          expect(association?.SecondarySubnetId).toBe(secondarySubnetId);

          // An unchanged redeploy plans nothing.
          const idle = yield* stack.plan(program(initial));
          expect(idle.resources.Acl?.action).toBe("noop");
          expect(idle.resources.Spare?.action).toBe("noop");
          expect(idle.resources.Association?.action).toBe("noop");

          // Entries and tags update in place: one entry changes, one is
          // dropped and two are added.
          const edited = {
            ...initial,
            entries: [
              {
                ruleNumber: 100,
                direction: "ingress",
                action: "allow",
                protocol: 6,
                ipv4CidrBlock: "0.0.0.0/0",
                portRange: { from: 8443, to: 8443 },
              },
              {
                ruleNumber: 200,
                direction: "ingress",
                action: "deny",
                protocol: 17,
                ipv4CidrBlock: "0.0.0.0/0",
                portRange: { from: 0, to: 65535 },
              },
              {
                ruleNumber: 110,
                direction: "egress",
                action: "allow",
                protocol: -1,
                ipv4CidrBlock: "0.0.0.0/0",
              },
            ],
            tags: { purpose: "alchemy-test", updated: "true" },
          } satisfies Parameters<typeof program>[0];
          const plan = yield* stack.plan(program(edited));
          expect(plan.resources.Acl?.action).toBe("update");
          expect(plan.resources.Association?.action).toBe("noop");

          const updated = yield* stack.deploy(program(edited));
          expect(updated.aclId).toBe(created.aclId);
          expect(updated.associationId).toBe(created.associationId);
          expect(yield* findEntries(updated.aclId)).toEqual([
            "egress:110:allow:-1",
            "ingress:100:allow:6",
            "ingress:200:deny:17",
          ]);
          const ports = yield* ec2.describeSecondaryNetworkAclEntries
            .items({
              Filters: [
                { Name: "secondary-network-acl-id", Values: [updated.aclId] },
                { Name: "rule-number", Values: ["100"] },
                { Name: "direction", Values: ["ingress"] },
              ],
            })
            .pipe(Stream.runCollect);
          expect(Array.from(ports)[0]?.PortRange).toMatchObject({ From: 8443, To: 8443 });
          expect((yield* findAcls(updated.aclId))[0]?.Tags).toContainEqual({
            Key: "updated",
            Value: "true",
          });

          // Pointing the subnet at the spare ACL replaces the association.
          const moved = { ...edited, associateWith: "Spare" } satisfies Parameters<
            typeof program
          >[0];
          const movePlan = yield* stack.plan(program(moved));
          expect(movePlan.resources.Association?.action).toBe("replace");
          const afterMove = yield* stack.deploy(program(moved));
          expect(afterMove.associationId).not.toBe(created.associationId);
          expect(afterMove.associatedAclId).toBe(created.spareId);
          expect(yield* waitUntilGone(findAssociations(created.associationId))).toEqual([]);

          // A new address type replaces the (now unassociated) ACL.
          const v6 = { ...moved, aclAddressType: "ipv6" } satisfies Parameters<typeof program>[0];
          const v6Plan = yield* stack.plan(program(v6));
          expect(v6Plan.resources.Acl?.action).toBe("replace");
          const replaced = yield* stack.deploy(program(v6));
          expect(replaced.aclId).not.toBe(created.aclId);
          expect((yield* findAcls(replaced.aclId))[0]?.AddressType).toBe("ipv6");
          expect(yield* waitUntilGone(findAcls(created.aclId))).toEqual([]);

          yield* stack.destroy();

          expect(yield* waitUntilGone(findAssociations(afterMove.associationId))).toEqual([]);
          expect(yield* waitUntilGone(findAcls(replaced.aclId))).toEqual([]);
          expect(yield* waitUntilGone(findAcls(created.spareId))).toEqual([]);
        }),
      { timeout: 600_000 },
    );
  },
);
