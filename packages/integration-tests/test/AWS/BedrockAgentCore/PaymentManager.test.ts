import * as AWS from "@alchemy.run/aws";
import { PaymentManager } from "@alchemy.run/aws/BedrockAgentCore";
import { Role } from "@alchemy.run/aws/IAM/Role";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as control from "@distilled.cloud/aws/bedrock-agentcore-control";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";

const { test } = Test.make({ providers: AWS.providers() });

const tags = ["provider:aws", "provider:aws:bedrockagentcore", "live"];

// Ungated typed-error probe: prove the distilled error union carries the
// not-found tag this provider's read/delete paths depend on.
test.provider(
  "getPaymentManager on a nonexistent id fails with ResourceNotFoundException",
  () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        control.getPaymentManager({ paymentManagerId: "alchemynonexistentprobe-0000000000" }),
      );
      expect(error._tag).toBe("ResourceNotFoundException");
    }),
  { tags },
);

// Two payment managers created at the same moment conflict, and the create
// that loses leaves behind a service-linked workload identity nobody can
// delete. Every suite that creates one takes this lock.
const paymentManagerLock = "aws:agentcore-payment-manager";

const assertPaymentManagerGone = (paymentManagerId: string) =>
  Effect.gen(function* () {
    const status = yield* control.getPaymentManager({ paymentManagerId }).pipe(
      Effect.map((m) => m.status as string),
      Effect.catchTag("ResourceNotFoundException", () => Effect.succeed("GONE" as string)),
    );
    if (status !== "GONE") {
      return yield* Effect.fail(new Error(`payment manager still exists (status: ${status})`));
    }
  }).pipe(
    Effect.retry({ schedule: Schedule.max([Schedule.fixed("5 seconds"), Schedule.recurs(12)]) }),
  );

const paymentsStack = (description: string) =>
  Effect.gen(function* () {
    const role = yield* Role("PaymentsRole", {
      assumeRolePolicyDocument: {
        Version: "2012-10-17",
        Statement: [
          {
            Effect: "Allow",
            Principal: { Service: "bedrock-agentcore.amazonaws.com" },
            Action: ["sts:AssumeRole"],
          },
        ],
      },
      inlinePolicies: {
        "workload-identity": {
          Version: "2012-10-17",
          Statement: [
            {
              Effect: "Allow",
              Action: [
                "bedrock-agentcore:CreateWorkloadIdentity",
                "bedrock-agentcore:GetWorkloadIdentity",
                "bedrock-agentcore:UpdateWorkloadIdentity",
                "bedrock-agentcore:DeleteWorkloadIdentity",
                "bedrock-agentcore:TagResource",
                "bedrock-agentcore:UntagResource",
              ],
              Resource: ["*"],
            },
          ],
        },
      },
    });
    const payments = yield* PaymentManager("Payments", {
      description,
      roleArn: role.roleArn,
      tags: { fixture: "agentcore-payment-manager" },
    });
    return { payments };
  });

test.provider(
  "create payment manager, verify, update description, destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const { payments } = yield* stack.deploy(paymentsStack("first"));

      expect(payments.paymentManagerId).toBeTruthy();
      expect(payments.paymentManagerArn).toContain(payments.paymentManagerId);
      expect(payments.status).toBe("READY");

      // out-of-band verification via distilled
      const observed = yield* control.getPaymentManager({
        paymentManagerId: payments.paymentManagerId,
      });
      expect(observed.status).toBe("READY");
      expect(observed.authorizerType).toBe("AWS_IAM");
      expect(observed.description).toBe("first");

      // tags observed on the resource
      const observedTags = yield* control.listTagsForResource({
        resourceArn: payments.paymentManagerArn,
      });
      expect(observedTags.tags?.fixture).toBe("agentcore-payment-manager");
      expect(observedTags.tags?.["alchemy::id"]).toBe("Payments");

      // update in place — same payment manager, new description
      const { payments: updated } = yield* stack.deploy(paymentsStack("second"));
      expect(updated.paymentManagerId).toBe(payments.paymentManagerId);
      const observedUpdated = yield* control.getPaymentManager({
        paymentManagerId: payments.paymentManagerId,
      });
      expect(observedUpdated.description).toBe("second");
      // the neighboring settings survive the update
      expect(observedUpdated.roleArn).toBe(observed.roleArn);
      expect(observedUpdated.authorizerType).toBe("AWS_IAM");

      // an unchanged redeploy plans no update
      const plan = yield* stack.plan(paymentsStack("second"));
      expect(plan.resources.Payments?.action).toBe("noop");

      yield* stack.destroy();
      yield* assertPaymentManagerGone(payments.paymentManagerId);
    }),
  { tags, timeout: 300_000, exclusive: paymentManagerLock },
);
