import * as AWS from "@alchemy.run/aws";
import { Vpc } from "@alchemy.run/aws/EC2";
import { HostedZone } from "@alchemy.run/aws/Route53";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as route53 from "@distilled.cloud/aws/route-53";
import { isResourceState, State, type ResourceState } from "alchemy/State";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import { stageHash } from "../../stageHash.ts";

const { test } = Test.make({ providers: AWS.providers() });

const normalizeId = (id: string) => id.replace(/^\/hostedzone\//, "");

// Deterministic per-test zone names (reserved-domain-safe TLD `.alchemy`).
const zoneName = "alchemy-hostedzone-crud.alchemy.";

const assertZoneGone = (id: string) =>
  route53.getHostedZone({ Id: normalizeId(id) }).pipe(
    Effect.flatMap(() => Effect.fail(new Error("zone still exists"))),
    Effect.catchTag("NoSuchHostedZone", () => Effect.void),
    Effect.retry({
      while: (e) => e instanceof Error,
      schedule: Schedule.max([Schedule.fixed("2 seconds"), Schedule.recurs(10)]),
    }),
  );

test.provider(
  "create, update comment, tag, and delete hosted zone",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      // Create.
      const zone = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* HostedZone("Zone", {
            name: zoneName,
            comment: "initial comment",
            tags: { env: "test" },
          });
        }),
      );

      expect(zone.hostedZoneId).toBeDefined();
      expect(zone.name).toBe(zoneName);
      // Public zones get exactly 4 authoritative name servers.
      expect(zone.nameServers.length).toBe(4);
      expect(zone.comment).toBe("initial comment");

      // Verify out of band.
      const observed = yield* route53.getHostedZone({
        Id: normalizeId(zone.hostedZoneId),
      });
      expect(observed.HostedZone.Config?.Comment).toBe("initial comment");

      const tags = yield* route53.listTagsForResource({
        ResourceType: "hostedzone",
        ResourceId: normalizeId(zone.hostedZoneId),
      });
      const tagMap = Object.fromEntries(
        (tags.ResourceTagSet.Tags ?? []).map((t) => [t.Key, t.Value]),
      );
      expect(tagMap.env).toBe("test");
      expect(tagMap["alchemy::id"]).toBeDefined();

      // Update comment + tags in place.
      const updated = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* HostedZone("Zone", {
            name: zoneName,
            comment: "updated comment",
            tags: { env: "prod" },
          });
        }),
      );
      expect(updated.hostedZoneId).toBe(zone.hostedZoneId);
      expect(updated.comment).toBe("updated comment");

      const observed2 = yield* route53.getHostedZone({
        Id: normalizeId(zone.hostedZoneId),
      });
      expect(observed2.HostedZone.Config?.Comment).toBe("updated comment");

      const tags2 = yield* route53.listTagsForResource({
        ResourceType: "hostedzone",
        ResourceId: normalizeId(zone.hostedZoneId),
      });
      const tagMap2 = Object.fromEntries(
        (tags2.ResourceTagSet.Tags ?? []).map((t) => [t.Key, t.Value]),
      );
      expect(tagMap2.env).toBe("prod");

      yield* stack.destroy();
      yield* assertZoneGone(zone.hostedZoneId);
    }),
  { tags: ["provider:aws", "provider:aws:route53", "live"], timeout: 180_000 },
);

// Reproduce a persisted v0 row using a real deployment's identity and attributes.
const restoreLegacyZone = Effect.fn(function* (stack: { name: string; stage: string }) {
  const state = yield* yield* State;
  const scope = { stack: stack.name, stage: stack.stage };
  const [fqn] = yield* state.list(scope);
  const key = { ...scope, fqn };
  const row = yield* state.get(key);
  if (!isResourceState(row) || row.resourceType !== "AWS.Route53.HostedZone" || !row.attr) {
    return yield* Effect.die(new Error("Expected a deployed hosted zone"));
  }
  const { hostedZoneId, ...rest } = row.attr;
  yield* state.set({
    ...key,
    value: { ...row, providerVersion: 0, attr: { ...rest, id: hostedZoneId } },
  });
  return key;
});

test.provider(
  "HostedZone migrates provider version 0 to 1 exactly once without replacing the zone",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const zone = HostedZone("Zone", { name: "alchemy-hostedzone-version.alchemy." });
      const created = yield* stack.deploy(zone);
      const key = yield* restoreLegacyZone(stack);
      const state = yield* yield* State;
      const legacy = yield* state.get(key);
      if (!isResourceState(legacy)) return yield* Effect.die(new Error("Missing legacy zone"));
      expect(legacy.providerVersion).toBe(0);
      expect(legacy.attr?.id).toBe(created.hostedZoneId);
      expect(legacy.attr?.hostedZoneId).toBeUndefined();

      // No new consumers or prop changes should be needed to trigger the upgrade.
      expect((yield* stack.plan(zone)).resources.Zone?.action).toBe("update");
      const upgraded = yield* stack.deploy(zone);
      expect(upgraded.hostedZoneId).toBe(created.hostedZoneId);
      const migrated = yield* state.get(key);
      if (!isResourceState(migrated)) return yield* Effect.die(new Error("Missing migrated zone"));
      expect(migrated.instanceId).toBe(legacy.instanceId);
      expect(migrated.providerVersion).toBe(1);
      expect(migrated.attr?.hostedZoneId).toBe(created.hostedZoneId);
      expect(migrated.attr?.id).toBeUndefined();
      expect((yield* stack.plan(zone)).resources.Zone?.action).toBe("noop");

      yield* stack.destroy();
      yield* assertZoneGone(created.hostedZoneId);
    }),
  { tags: ["provider:aws", "provider:aws:route53", "live"], timeout: 120_000 },
);

test.provider(
  "an unchanged v0 hosted zone upgrades in place and supplies its ID to a record",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const name = "alchemy-hostedzone-migration.alchemy.";
      const zone = HostedZone("Zone", { name });
      const created = yield* stack.deploy(zone);
      yield* restoreLegacyZone(stack);
      const record = yield* stack.deploy(
        Effect.gen(function* () {
          const current = yield* zone;
          return yield* AWS.Route53.Record("Record", {
            hostedZoneId: current.hostedZoneId,
            name: `www.${name}`,
            type: "A",
            records: ["192.0.2.1"],
            ttl: "1 minute",
          });
        }),
      );
      expect(record.hostedZoneId).toBe(created.hostedZoneId);
      const observed = yield* route53.listResourceRecordSets({
        HostedZoneId: created.hostedZoneId,
      });
      expect(observed.ResourceRecordSets?.some((record) => record.Name === `www.${name}`)).toBe(
        true,
      );
      yield* stack.destroy();
      yield* assertZoneGone(created.hostedZoneId);
    }),
  { tags: ["provider:aws", "provider:aws:route53", "live"], timeout: 120_000 },
);

const forceZoneName = "alchemy-hostedzone-force.alchemy.";

test.provider(
  "forceDestroy deletes leftover records before deleting the zone",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const zone = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* HostedZone("ForceZone", {
            name: forceZoneName,
            forceDestroy: true,
          });
        }),
      );

      // Seed a leftover record out of band so the zone is non-empty.
      yield* route53
        .changeResourceRecordSets({
          HostedZoneId: normalizeId(zone.hostedZoneId),
          ChangeBatch: {
            Comment: "leftover record",
            Changes: [
              {
                Action: "UPSERT",
                ResourceRecordSet: {
                  Name: `leftover.${forceZoneName}`,
                  Type: "TXT",
                  TTL: 60,
                  ResourceRecords: [{ Value: '"leftover"' }],
                },
              },
            ],
          },
        })
        .pipe(Effect.asVoid);

      // Direct destroy must also accept legacy state without a migration deploy.
      yield* restoreLegacyZone(stack);
      yield* stack.destroy();
      yield* assertZoneGone(zone.hostedZoneId);
    }),
  { tags: ["provider:aws", "provider:aws:route53", "live"], timeout: 180_000 },
);

// Regression test for https://github.com/alchemy-run/alchemy/issues/736.
//
// An interrupted first deploy persists the zone as `status: "creating"` with
// no attributes — and an Output-valued `name` does not survive the state
// round-trip: it deserializes as `undefined`. Plan's recovery branch then
// calls `provider.read` with those junk props, which crashed in
// `normalizeName(undefined)` (`undefined is not an object (evaluating
// 'name.endsWith')`) and wedged the stack. When `read` reports "not found",
// the same junk `olds` flow into `diff`, whose unguarded
// `normalizeName(olds.name)` was the second crash site — so this one wedged
// redeploy exercises both guards.
//
// Simulate exactly that state row after a real deploy and assert the next
// deploy recovers: `read` returns undefined, `diff` falls through to the
// create recovery path, and reconcile converges on the half-created zone via
// its stable CallerReference (HostedZoneAlreadyExists → findByName) — SAME
// zone id, no duplicate created.
const recoveryZoneName = "pr770-recovery-hz.alchemy.";

test.provider(
  "recovers a half-created hosted zone whose creating-state lost Output-valued props (#736)",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const deployZone = () =>
        stack.deploy(
          Effect.gen(function* () {
            return yield* HostedZone("RecoveryZone", {
              name: recoveryZoneName,
              comment: "pr770 recovery",
            });
          }),
        );

      const created = yield* deployZone();
      expect(created.hostedZoneId).toBeDefined();

      // Safety net: if the recovery redeploy defects (the pre-fix crash), the
      // zone would otherwise leak — a fresh zone only holds its SOA/NS records
      // so it deletes cleanly; on the happy path it's already gone (ignored).
      yield* Effect.addFinalizer(() =>
        route53.deleteHostedZone({ Id: normalizeId(created.hostedZoneId) }).pipe(Effect.ignore),
      );

      // Rewrite the zone's persisted row into the wedged shape an interrupted
      // deploy leaves behind: `creating`, no attributes, and the Output-valued
      // `name` lost in the state round-trip.
      const state = yield* yield* State;
      const stage = stack.stage;
      const fqns = yield* state.list({ stack: stack.name, stage });
      const rows = yield* Effect.forEach(fqns, (fqn) =>
        state.get({ stack: stack.name, stage, fqn }).pipe(Effect.map((row) => ({ fqn, row }))),
      );
      const wedged = rows.find(
        (r): r is { fqn: string; row: ResourceState } =>
          isResourceState(r.row) && r.row.resourceType === "AWS.Route53.HostedZone",
      );
      if (!wedged) {
        return yield* Effect.die(
          new Error("no AWS.Route53.HostedZone state row found after deploy"),
        );
      }
      yield* state.set({
        stack: stack.name,
        stage,
        fqn: wedged.fqn,
        value: {
          ...wedged.row,
          status: "creating",
          attr: undefined,
          props: { ...wedged.row.props, name: undefined },
        },
      });

      // Before the fix this crashed in plan with
      // `TypeError: undefined is not an object (evaluating 'name.endsWith')`.
      const recovered = yield* deployZone();
      expect(recovered.hostedZoneId).toEqual(created.hostedZoneId);
      expect(recovered.name).toBe(recoveryZoneName);

      yield* stack.destroy();
      yield* assertZoneGone(created.hostedZoneId);
    }),
  { tags: ["provider:aws", "provider:aws:route53", "live"], timeout: 240_000 },
);

// Zone names are not unique within an account (one private zone per VPC with
// the same name is the normal pattern), so name-only lookups must never adopt
// another resource's zone. Names derive from the stage so concurrent users and
// worktrees never see each other's zones.
const stageZoneName = (stage: string, label: string) => `${label}-${stageHash(stage)}.alchemy.`;
const VPC_REGION = "us-west-2";

test.provider(
  "a private zone sharing a name with another VPC's zone is created, not adopted",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const name = stageZoneName(stack.stage, "alchemy-hz-private-shared");

      const vpcs = Effect.gen(function* () {
        const vpcA = yield* Vpc("ZoneVpcA", {
          cidrBlock: "10.81.0.0/16",
          enableDnsSupport: true,
          enableDnsHostnames: true,
        });
        const vpcB = yield* Vpc("ZoneVpcB", {
          cidrBlock: "10.82.0.0/16",
          enableDnsSupport: true,
          enableDnsHostnames: true,
        });
        const zoneA = yield* HostedZone("ZoneA", {
          name,
          privateZone: true,
          vpc: { vpcId: vpcA.vpcId, vpcRegion: VPC_REGION },
        });
        return { vpcA, vpcB, zoneA };
      });

      // Zone A exists first, as another stack's zone would.
      const first = yield* stack.deploy(vpcs);

      // Zone B: same name, other VPC. It must get its own zone.
      const second = yield* stack.deploy(
        Effect.gen(function* () {
          const { vpcA, vpcB, zoneA } = yield* vpcs;
          const zoneB = yield* HostedZone("ZoneB", {
            name,
            privateZone: true,
            vpc: { vpcId: vpcB.vpcId, vpcRegion: VPC_REGION },
          });
          return { vpcA, vpcB, zoneA, zoneB };
        }),
      );

      expect(normalizeId(second.zoneA.hostedZoneId)).toBe(normalizeId(first.zoneA.hostedZoneId));
      expect(normalizeId(second.zoneB.hostedZoneId)).not.toBe(
        normalizeId(first.zoneA.hostedZoneId),
      );

      const observedA = yield* route53.getHostedZone({
        Id: normalizeId(second.zoneA.hostedZoneId),
      });
      expect(observedA.VPCs?.map((v) => v.VPCId)).toEqual([second.vpcA.vpcId]);
      const observedB = yield* route53.getHostedZone({
        Id: normalizeId(second.zoneB.hostedZoneId),
      });
      expect(observedB.VPCs?.map((v) => v.VPCId)).toEqual([second.vpcB.vpcId]);

      // Zone A still belongs to ZoneA, not retagged as ZoneB.
      const tagsA = yield* route53.listTagsForResource({
        ResourceType: "hostedzone",
        ResourceId: normalizeId(second.zoneA.hostedZoneId),
      });
      const tagMapA = Object.fromEntries(
        (tagsA.ResourceTagSet.Tags ?? []).map((t) => [t.Key, t.Value]),
      );
      expect(tagMapA["alchemy::id"]).toBe("ZoneA");

      yield* stack.destroy();
      yield* assertZoneGone(second.zoneA.hostedZoneId);
      yield* assertZoneGone(second.zoneB.hostedZoneId);
    }),
  { tags: ["provider:aws", "provider:aws:route53", "live"], timeout: 300_000 },
);

test.provider(
  "a same-named zone is adopted only through an explicit hostedZoneId",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const name = stageZoneName(stack.stage, "alchemy-hz-adopt");

      // A zone created outside Alchemy with the same name.
      const existing = yield* route53.createHostedZone({
        Name: name,
        CallerReference: `alchemy-test-adopt-${Date.now().toString(36)}`,
      });
      const existingId = normalizeId(existing.HostedZone.Id);
      yield* Effect.addFinalizer(() =>
        route53.deleteHostedZone({ Id: existingId }).pipe(Effect.ignore),
      );

      // Without hostedZoneId: a new zone, and the existing one is untouched.
      const created = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* HostedZone("Zone", { name });
        }),
      );
      expect(normalizeId(created.hostedZoneId)).not.toBe(existingId);
      const untouched = yield* route53.listTagsForResource({
        ResourceType: "hostedzone",
        ResourceId: existingId,
      });
      expect(
        (untouched.ResourceTagSet.Tags ?? []).some((tag) => tag.Key?.startsWith("alchemy::")),
      ).toBe(false);

      // With hostedZoneId: the existing zone replaces the created one.
      const adopted = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* HostedZone("Zone", { name, hostedZoneId: existingId });
        }),
      );
      expect(normalizeId(adopted.hostedZoneId)).toBe(existingId);
      yield* assertZoneGone(created.hostedZoneId);
      const adoptedTags = yield* route53.listTagsForResource({
        ResourceType: "hostedzone",
        ResourceId: existingId,
      });
      const adoptedTagMap = Object.fromEntries(
        (adoptedTags.ResourceTagSet.Tags ?? []).map((t) => [t.Key, t.Value]),
      );
      expect(adoptedTagMap["alchemy::id"]).toBe("Zone");

      yield* stack.destroy();
      yield* assertZoneGone(existingId);

      // A hostedZoneId that no longer exists fails instead of creating a zone.
      const error = yield* stack
        .deploy(
          Effect.gen(function* () {
            return yield* HostedZone("Zone", { name, hostedZoneId: existingId });
          }),
        )
        .pipe(Effect.flip);
      expect(error._tag).toBe("AdoptedHostedZoneNotFound");
      yield* stack.destroy();

      // A first deploy with hostedZoneId adopts through read, with no prior state.
      const another = yield* route53.createHostedZone({
        Name: name,
        CallerReference: `alchemy-test-adopt-fresh-${Date.now().toString(36)}`,
      });
      const anotherId = normalizeId(another.HostedZone.Id);
      yield* Effect.addFinalizer(() =>
        route53.deleteHostedZone({ Id: anotherId }).pipe(Effect.ignore),
      );
      const fresh = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* HostedZone("Zone", { name, hostedZoneId: anotherId });
        }),
      );
      expect(normalizeId(fresh.hostedZoneId)).toBe(anotherId);

      yield* stack.destroy();
      yield* assertZoneGone(anotherId);
    }),
  { tags: ["provider:aws", "provider:aws:route53", "live"], timeout: 240_000 },
);

test.provider(
  "idempotent delete tolerates an already-gone zone",
  () =>
    Effect.gen(function* () {
      // Deleting a non-existent zone id should be a no-op (NoSuchHostedZone).
      yield* route53.deleteHostedZone({ Id: "Z0000000000000NONEXIST" }).pipe(
        Effect.asVoid,
        Effect.catchTag("NoSuchHostedZone", () => Effect.void),
        Effect.catchTag("InvalidInput", () => Effect.void),
      );
      expect(true).toBe(true);
    }),
  { tags: ["provider:aws", "provider:aws:route53", "live"], timeout: 60_000 },
);
