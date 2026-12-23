import * as AWS from "@alchemy.run/aws";
import { User, type PolicyDocument } from "@alchemy.run/aws/IAM";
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
  "list enumerates the deployed user",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const user = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* User("ListUser", {
            tags: {
              env: "test",
            },
          });
        }),
      );

      const provider = yield* Provider.findProvider(User);
      const all = yield* provider.list();

      const found = all.find((u) => u.userName === user.userName);
      expect(found).toBeDefined();
      expect(found?.userArn).toBe(user.userArn);

      yield* stack.destroy();

      const deleted = yield* IAM.getUser({
        UserName: user.userName,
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
        User("EquivalentInlineUser", { inlinePolicies: { Inline: document } });

      const user = yield* stack.deploy(program(declaredPolicyDocument("s3:ListBucket")));
      const readDocument = IAM.getUserPolicy({
        UserName: user.userName,
        PolicyName: "Inline",
      }).pipe(Effect.map(({ PolicyDocument }) => decodeIamPolicyDocument(PolicyDocument)));
      expect((yield* readDocument).Statement[0].Resource).toBe("*");

      // Reordered keys and a one-item Resource list: the props changed, so the
      // engine plans an update and reconcile runs, but IAM must not be written.
      const plan = yield* stack.plan(program(reformattedPolicyDocument));
      expect(plan.resources.EquivalentInlineUser?.action).toBe("update");
      yield* stack.deploy(program(reformattedPolicyDocument));
      expect((yield* readDocument).Statement[0].Resource).toBe("*");

      yield* stack.deploy(program(declaredPolicyDocument("s3:GetObject")));
      expect((yield* readDocument).Statement[0].Action).toEqual(["s3:GetObject"]);

      yield* stack.destroy();
      const deleted = yield* IAM.getUser({ UserName: user.userName }).pipe(
        Effect.catchTag("NoSuchEntityException", () => Effect.undefined),
      );
      expect(deleted).toBeUndefined();
    }),
  { tags: ["provider:aws", "provider:aws:iam", "live"] },
);
