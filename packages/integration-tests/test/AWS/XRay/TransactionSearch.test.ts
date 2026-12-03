import * as AWS from "@alchemy.run/aws";
import { TransactionSearch } from "@alchemy.run/aws/XRay";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as logs from "@distilled.cloud/aws/cloudwatch-logs";
import * as xray from "@distilled.cloud/aws/xray";
import * as Effect from "effect/Effect";

const { test } = Test.make({ providers: AWS.providers() });

const indexingPercentage = xray
  .getIndexingRules({})
  .pipe(
    Effect.map(
      (result) =>
        result.IndexingRules?.find((rule) => rule.Name === "Default")?.Rule?.Probabilistic
          ?.DesiredSamplingPercentage,
    ),
  );

const policyNames = logs
  .describeResourcePolicies({ limit: 50 })
  .pipe(Effect.map((result) => (result.resourcePolicies ?? []).map((policy) => policy.policyName)));

// An account-wide setting other X-Ray tests see. Each switch stays PENDING
// for about seven minutes and refuses the next one, so turning it on and
// restoring it takes over a quarter hour.
test.provider.skipIf(!!process.env.FAST)(
  "captures the account's settings, turns Transaction Search on, and restores them on destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const before = yield* xray.getTraceSegmentDestination({});
      const beforePercentage = yield* indexingPercentage;
      const percentage = beforePercentage === 2 ? 3 : 2;

      const search = yield* stack.deploy(
        TransactionSearch("TransactionSearch", { indexingPercentage: percentage }),
      );
      expect(search.destination).toBe("CloudWatchLogs");
      expect(search.captured).toEqual({
        destination: before.Destination,
        indexingPercentage: beforePercentage,
      });
      expect((yield* xray.getTraceSegmentDestination({})).Destination).toBe("CloudWatchLogs");
      expect(yield* indexingPercentage).toBe(percentage);
      expect(yield* policyNames).toContain(search.policyName);

      yield* stack.destroy();
      expect((yield* xray.getTraceSegmentDestination({})).Destination).toBe(before.Destination);
      expect(yield* indexingPercentage).toBe(beforePercentage);
      expect(yield* policyNames).not.toContain(search.policyName);
    }),
  {
    tags: ["provider:aws", "provider:aws:xray", "live"],
    timeout: 1_800_000,
    exclusive: "aws:xray-trace-destination",
  },
);
