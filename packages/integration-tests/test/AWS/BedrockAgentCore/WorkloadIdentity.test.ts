import * as AWS from "@alchemy.run/aws";
import { WorkloadIdentity } from "@alchemy.run/aws/BedrockAgentCore";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as control from "@distilled.cloud/aws/bedrock-agentcore-control";
import * as Effect from "effect/Effect";

const { test } = Test.make({ providers: AWS.providers() });

// An ungated probe: the typed tag the read and delete paths depend on.
test.provider(
  "getWorkloadIdentity on a nonexistent name fails with ResourceNotFoundException",
  () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        control.getWorkloadIdentity({ name: "alchemy_nonexistent_probe_0000" }),
      );
      expect(error._tag).toBe("ResourceNotFoundException");
    }),
  { tags: ["provider:aws", "provider:aws:bedrockagentcore", "live"] },
);

test.provider(
  "a workload identity is declared, its return URLs changed in place, and deleted",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const program = (urls: string[] | undefined) =>
        Effect.gen(function* () {
          return yield* WorkloadIdentity("Identity", {
            allowedResourceOauth2ReturnUrls: urls,
            tags: { fixture: "workload-identity" },
          });
        });

      const first = yield* stack.deploy(program(undefined));
      const observed = yield* control.getWorkloadIdentity({ name: first.name });
      expect(observed.workloadIdentityArn).toBe(first.workloadIdentityArn);
      expect(observed.allowedResourceOauth2ReturnUrls ?? []).toEqual([]);

      const second = yield* stack.deploy(program(["https://app.example.com/callback"]));
      expect(second.workloadIdentityArn).toBe(first.workloadIdentityArn);
      expect(
        (yield* control.getWorkloadIdentity({ name: first.name })).allowedResourceOauth2ReturnUrls,
      ).toEqual(["https://app.example.com/callback"]);

      // The same URLs again change nothing.
      const unchanged = yield* stack.plan(program(["https://app.example.com/callback"]));
      expect(unchanged.resources.Identity?.action).toBe("noop");

      yield* stack.destroy();
      const gone = yield* Effect.flip(control.getWorkloadIdentity({ name: first.name }));
      expect(gone._tag).toBe("ResourceNotFoundException");
    }),
  { timeout: 180_000, tags: ["provider:aws", "provider:aws:bedrockagentcore", "live"] },
);
