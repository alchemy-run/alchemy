import * as AWS from "@alchemy.run/aws";
import { AgenticAccountSetup } from "@alchemy.run/aws/WorkSpaces";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as iam from "@distilled.cloud/aws/iam";
import { Region as AwsRegion } from "@distilled.cloud/aws/Region";
import * as workspaces from "@distilled.cloud/aws/workspaces";
import * as Effect from "effect/Effect";

const { test } = Test.make({ providers: AWS.providers() });

// Agentic WorkSpaces is served in us-east-2 only for now, so the resources
// and every out-of-band call are pinned there.
const region = "us-east-2";
const inRegion = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.provideService(AwsRegion, Effect.succeed(region)));

const setupStatus = workspaces.getAgenticAccountSetup({}).pipe(
  Effect.map((r) => r.AgenticAccountSetup.Status),
  inRegion,
);

const roleName = "AgenticWorkspacesInferenceRole";
const policyName = "AgenticWorkspacesInferencePolicy";

/** The role's ARN and whether its inline policy exists; `undefined` without a role. */
const inferenceRole = iam.getRole({ RoleName: roleName }).pipe(
  Effect.flatMap((r) =>
    iam.listRolePolicies({ RoleName: roleName }).pipe(
      Effect.map((policies) => ({
        arn: r.Role.Arn,
        hasPolicy: policies.PolicyNames.includes(policyName),
      })),
    ),
  ),
  Effect.catchTag("NoSuchEntityException", () => Effect.succeed(undefined)),
);

describe(
  "AWS.WorkSpaces.AgenticAccountSetup",
  { tags: ["provider:aws", "provider:aws:workspaces", "live"] },
  () => {
    test.provider(
      "sets the account up, restores a deleted inference role, and removes the role on destroy",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();

          const program = Effect.gen(function* () {
            const setup = yield* AgenticAccountSetup("Setup", { region });
            return {
              status: setup.status,
              region: setup.region,
              inferenceRoleArn: setup.inferenceRoleArn,
            };
          });
          const deployed = yield* stack.deploy(program);
          expect(deployed.status).toEqual("READY");
          expect(deployed.region).toEqual(region);

          // Out-of-band verification via distilled.
          expect(yield* setupStatus).toEqual("READY");
          expect(yield* inferenceRole).toEqual({ arn: deployed.inferenceRoleArn, hasPolicy: true });

          // An unchanged program plans nothing.
          expect((yield* stack.plan(program)).resources.Setup).toMatchObject({ action: "noop" });

          // AWS never recreates the role, and the account still reports READY
          // without it: the next deploy puts it back.
          yield* iam.deleteRolePolicy({ RoleName: roleName, PolicyName: policyName });
          yield* iam.deleteRole({ RoleName: roleName });
          expect(yield* setupStatus).toEqual("READY");
          expect((yield* stack.plan(program)).resources.Setup).toMatchObject({
            action: "update",
          });
          const restored = yield* stack.deploy(program);
          expect(yield* inferenceRole).toEqual({ arn: restored.inferenceRoleArn, hasPolicy: true });

          // AWS has no operation that undoes setup. Destroy removes the role
          // this stack created and leaves the account set up.
          yield* stack.destroy();
          expect(yield* inferenceRole).toBeUndefined();
          expect(yield* setupStatus).toEqual("READY");
        }),
      { timeout: 240_000, exclusive: "aws:workspaces-agentic-setup" },
    );
  },
);
