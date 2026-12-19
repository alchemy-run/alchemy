import * as AWS from "@alchemy.run/aws";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as ElastiCache from "@distilled.cloud/aws/elasticache";
import * as Effect from "effect/Effect";
import {
  assertReplicationGroupGone,
  getProvisionedNetwork,
  shareProvisionedNetwork,
} from "./ProvisionedFixture.ts";

const { test, beforeAll, afterAll } = Test.make({
  providers: AWS.providers(),
});
shareProvisionedNetwork({ beforeAll, afterAll });

test.provider.skipIf(!!process.env.FAST)(
  "moves an existing group's in-transit encryption through preferred, required, and off",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const deploy = (
        transitEncryption: AWS.ElastiCache.ReplicationGroupProps["transitEncryption"],
      ) =>
        stack.deploy(
          Effect.gen(function* () {
            const net = yield* getProvisionedNetwork;
            return yield* AWS.ElastiCache.ReplicationGroup("TlsCache", {
              description: "alchemy in-transit encryption cache",
              engine: "valkey",
              nodeType: "cache.t4g.micro",
              subnetGroupName: net.subnetGroupName,
              securityGroupIds: [net.securityGroupId],
              replicasPerNodeGroup: 0,
              transitEncryption,
              tags: { fixture: "elasticache-provisioned" },
            });
          }),
        );
      const observe = (name: string) =>
        ElastiCache.describeReplicationGroups({ ReplicationGroupId: name }).pipe(
          Effect.map((response) => {
            const group = response.ReplicationGroups?.[0];
            return {
              enabled: group?.TransitEncryptionEnabled ?? false,
              mode: group?.TransitEncryptionEnabled ? group.TransitEncryptionMode : undefined,
            };
          }),
        );

      const created = yield* deploy(false);
      expect(yield* observe(created.replicationGroupId)).toEqual({
        enabled: false,
        mode: undefined,
      });

      const preferred = yield* deploy({ mode: "preferred" });
      expect(preferred.replicationGroupId).toBe(created.replicationGroupId);
      expect(preferred.transitEncryptionEnabled).toBe(true);
      expect(yield* observe(created.replicationGroupId)).toEqual({
        enabled: true,
        mode: "preferred",
      });

      yield* deploy({ mode: "required" });
      expect(yield* observe(created.replicationGroupId)).toEqual({
        enabled: true,
        mode: "required",
      });

      const off = yield* deploy(false);
      expect(off.replicationGroupId).toBe(created.replicationGroupId);
      expect(off.transitEncryptionEnabled).toBe(false);
      expect(yield* observe(created.replicationGroupId)).toEqual({
        enabled: false,
        mode: undefined,
      });

      yield* stack.destroy();
      yield* assertReplicationGroupGone(created.replicationGroupId);
    }),
  {
    tags: ["provider:aws", "provider:aws:ec2", "provider:aws:elasticache", "live"],
    timeout: 5_400_000,
  },
);
