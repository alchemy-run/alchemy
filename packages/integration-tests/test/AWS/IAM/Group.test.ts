import * as AWS from "@alchemy.run/aws";
import { Group, type PolicyDocument } from "@alchemy.run/aws/IAM";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as IAM from "@distilled.cloud/aws/iam";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import {
  declaredPolicyDocument,
  decodeIamPolicyDocument,
  reformattedPolicyDocument,
} from "./fixtures.ts";

const { test } = Test.make({ providers: AWS.providers() });

test.provider(
  "list enumerates the deployed group",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const group = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* Group("ListGroup", {
            groupName: "alchemy-test-group-list",
            inlinePolicies: {
              SupportReadOnly: {
                Version: "2012-10-17",
                Statement: [
                  {
                    Effect: "Allow",
                    Action: ["cloudwatch:Get*", "cloudwatch:List*"],
                    Resource: ["*"],
                  },
                ],
              },
            },
          });
        }),
      );

      const provider = yield* Provider.findProvider(Group);
      const all = yield* provider.list();

      const found = all.find((g) => g.groupName === group.groupName);
      expect(found).toBeDefined();
      expect(found?.groupArn).toBe(group.groupArn);
      expect(found?.inlinePolicies.SupportReadOnly).toBeDefined();

      yield* stack.destroy();

      const deleted = yield* IAM.getGroup({
        GroupName: group.groupName,
      }).pipe(Effect.option);
      expect(deleted._tag).toBe("None");
    }),
  { tags: ["provider:aws", "provider:aws:iam", "live"] },
);

test.provider(
  "does not rewrite an equivalent inline policy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const program = (document: PolicyDocument) =>
        Group("EquivalentInlineGroup", { inlinePolicies: { Inline: document } });

      const group = yield* stack.deploy(program(declaredPolicyDocument("s3:ListBucket")));
      const readDocument = IAM.getGroupPolicy({
        GroupName: group.groupName,
        PolicyName: "Inline",
      }).pipe(Effect.map(({ PolicyDocument }) => decodeIamPolicyDocument(PolicyDocument)));
      expect((yield* readDocument).Statement[0].Resource).toBe("*");

      // Reordered keys and a one-item Resource list: the props changed, so the
      // engine plans an update and reconcile runs, but IAM must not be written.
      const plan = yield* stack.plan(program(reformattedPolicyDocument));
      expect(plan.resources.EquivalentInlineGroup?.action).toBe("update");
      yield* stack.deploy(program(reformattedPolicyDocument));
      expect((yield* readDocument).Statement[0].Resource).toBe("*");

      yield* stack.deploy(program(declaredPolicyDocument("s3:GetObject")));
      expect((yield* readDocument).Statement[0].Action).toEqual(["s3:GetObject"]);

      yield* stack.destroy();
      const deleted = yield* IAM.getGroup({ GroupName: group.groupName }).pipe(
        Effect.catchTag("NoSuchEntityException", () => Effect.undefined),
      );
      expect(deleted).toBeUndefined();
    }),
  { tags: ["provider:aws", "provider:aws:iam", "live"] },
);
