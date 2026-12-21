import * as AWS from "@alchemy.run/aws";
import { ReplicationGroup } from "@alchemy.run/aws/ElastiCache";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as ElastiCache from "@distilled.cloud/aws/elasticache";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import {
  assertReplicationGroupGone,
  getProvisionedNetwork,
  shareProvisionedNetwork,
} from "./ProvisionedFixture.ts";

const { test, beforeAll, afterAll } = Test.make({
  providers: AWS.providers(),
});
shareProvisionedNetwork({ beforeAll, afterAll });

// Snapshot names are account-wide: derive one per stage so concurrent users
// and worktrees never share it.
const finalSnapshotNameFor = (stage: string) =>
  `alchemy-final-${stage}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/-+$/, "");

const deleteFinalSnapshot = (finalSnapshotName: string) =>
  ElastiCache.deleteSnapshot({ SnapshotName: finalSnapshotName }).pipe(
    Effect.catchTag("SnapshotNotFoundFault", () => Effect.void),
    Effect.retry({
      while: (error) => error._tag === "InvalidSnapshotStateFault",
      schedule: Schedule.max([Schedule.fixed("15 seconds"), Schedule.recurs(12)]),
    }),
  );

const assertFinalSnapshotAvailable = (finalSnapshotName: string) =>
  ElastiCache.describeSnapshots({ SnapshotName: finalSnapshotName }).pipe(
    Effect.flatMap((result) =>
      result.Snapshots?.[0]?.SnapshotStatus === "available"
        ? Effect.void
        : Effect.fail(new Error(`snapshot '${finalSnapshotName}' is not ready`)),
    ),
    Effect.retry({
      schedule: Schedule.max([Schedule.fixed("30 seconds"), Schedule.recurs(30)]),
    }),
  );

test.provider.skipIf(!!process.env.FAST)(
  "replace a replication group when its port changes",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const net = yield* getProvisionedNetwork;
      const deploy = (port: number) =>
        stack.deploy(
          Effect.gen(function* () {
            const cache = yield* ReplicationGroup("Cache", {
              description: "alchemy replacement cache",
              engine: "valkey",
              nodeType: "cache.t4g.micro",
              subnetGroupName: net.subnetGroupName,
              securityGroupIds: [net.securityGroupId],
              replicasPerNodeGroup: 0,
              port,
            });
            return { cache };
          }),
        );

      const { cache } = yield* deploy(6379);
      const { cache: replaced } = yield* deploy(6380);
      expect(replaced.replicationGroupId).not.toBe(cache.replicationGroupId);
      expect(replaced.primaryEndpointPort).toBe(6380);
      yield* assertReplicationGroupGone(cache.replicationGroupId);

      yield* stack.destroy();
      yield* assertReplicationGroupGone(replaced.replicationGroupId);
    }),
  {
    tags: ["provider:aws", "provider:aws:ec2", "provider:aws:elasticache", "live"],
    timeout: 2_700_000,
  },
);

test.provider.skipIf(!!process.env.FAST)(
  "create and clean up the requested final snapshot",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const finalSnapshotName = finalSnapshotNameFor(stack.stage);
      yield* deleteFinalSnapshot(finalSnapshotName);
      const net = yield* getProvisionedNetwork;
      const { cache } = yield* stack.deploy(
        Effect.gen(function* () {
          const cache = yield* ReplicationGroup("Cache", {
            description: "alchemy final snapshot cache",
            engine: "valkey",
            nodeType: "cache.t4g.micro",
            subnetGroupName: net.subnetGroupName,
            securityGroupIds: [net.securityGroupId],
            replicasPerNodeGroup: 0,
            finalSnapshotName,
          });
          return { cache };
        }),
      );

      yield* stack.destroy();
      yield* assertReplicationGroupGone(cache.replicationGroupId);
      yield* assertFinalSnapshotAvailable(finalSnapshotName);
      yield* deleteFinalSnapshot(finalSnapshotName);
    }).pipe(
      Effect.ensuring(deleteFinalSnapshot(finalSnapshotNameFor(stack.stage)).pipe(Effect.ignore)),
    ),
  {
    tags: ["provider:aws", "provider:aws:ec2", "provider:aws:elasticache", "live"],
    timeout: 2_700_000,
  },
);
