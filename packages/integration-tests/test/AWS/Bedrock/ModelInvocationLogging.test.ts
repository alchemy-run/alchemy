import * as AWS from "@alchemy.run/aws";
import { ModelInvocationLogging } from "@alchemy.run/aws/Bedrock";
import { AWSEnvironment } from "@alchemy.run/aws/Environment";
import { Role } from "@alchemy.run/aws/IAM/Role";
import { LogGroup } from "@alchemy.run/aws/Logs";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as bedrock from "@distilled.cloud/aws/bedrock";
import * as Effect from "effect/Effect";

const { test } = Test.make({ providers: AWS.providers() });

const tags = ["provider:aws", "provider:aws:bedrock", "live"];

const observed = bedrock
  .getModelInvocationLoggingConfiguration({})
  .pipe(Effect.map((response) => response.loggingConfig));

// One configuration per account and Region: serialize with every other
// suite that turns invocation logging on.
test.provider(
  "turn invocation logging on, narrow it to text, turn it off on destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const { region, accountId } = yield* AWSEnvironment.current;

      const program = (textOnly: boolean) =>
        Effect.gen(function* () {
          const logGroup = yield* LogGroup("InvocationLogs", { retention: "1 day" });
          const role = yield* Role("InvocationLoggingRole", {
            assumeRolePolicyDocument: {
              Version: "2012-10-17",
              Statement: [
                {
                  Effect: "Allow",
                  Principal: { Service: "bedrock.amazonaws.com" },
                  Action: ["sts:AssumeRole"],
                  Condition: { StringEquals: { "aws:SourceAccount": accountId } },
                },
              ],
            },
            inlinePolicies: {
              WriteInvocationLogs: {
                Version: "2012-10-17",
                Statement: [
                  {
                    Effect: "Allow",
                    Action: ["logs:CreateLogStream", "logs:PutLogEvents"],
                    Resource: [`arn:aws:logs:${region}:${accountId}:log-group:*`],
                  },
                ],
              },
            },
          });
          const logging = yield* ModelInvocationLogging("InvocationLogging", {
            cloudWatchConfig: { logGroupName: logGroup.logGroupName, roleArn: role.roleArn },
            ...(textOnly
              ? {
                  imageDataDeliveryEnabled: false,
                  embeddingDataDeliveryEnabled: false,
                  videoDataDeliveryEnabled: false,
                  audioDataDeliveryEnabled: false,
                }
              : {}),
          });
          return { logGroup, logging };
        });

      const { logGroup, logging } = yield* stack.deploy(program(false));
      expect(logging.cloudWatchConfig?.logGroupName).toBe(logGroup.logGroupName);
      expect(logging.imageDataDeliveryEnabled).toBe(true);

      // out-of-band verification via distilled
      const created = yield* observed;
      expect(created?.cloudWatchConfig?.logGroupName).toBe(logGroup.logGroupName);
      expect(created?.textDataDeliveryEnabled).toBe(true);
      expect(created?.audioDataDeliveryEnabled).toBe(true);

      // An unchanged redeploy plans nothing.
      const unchanged = yield* stack.plan(program(false));
      expect(unchanged.resources.InvocationLogging?.action).toBe("noop");

      const { logging: narrowed } = yield* stack.deploy(program(true));
      expect(narrowed.imageDataDeliveryEnabled).toBe(false);
      const afterNarrow = yield* observed;
      expect(afterNarrow?.textDataDeliveryEnabled).toBe(true);
      expect(afterNarrow?.imageDataDeliveryEnabled).toBe(false);
      expect(afterNarrow?.embeddingDataDeliveryEnabled).toBe(false);
      expect(afterNarrow?.videoDataDeliveryEnabled).toBe(false);
      expect(afterNarrow?.audioDataDeliveryEnabled).toBe(false);
      expect(afterNarrow?.cloudWatchConfig?.logGroupName).toBe(logGroup.logGroupName);

      yield* stack.destroy();
      expect(yield* observed).toBeUndefined();
    }),
  { tags, timeout: 180_000, exclusive: "aws:bedrock-invocation-logging" },
);
