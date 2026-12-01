import * as AWS from "@alchemy.run/aws";
import { AWSEnvironment } from "@alchemy.run/aws/Environment";
import { ModelMonitorConfig } from "@alchemy.run/aws/SageMaker";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as preview from "@distilled.cloud/aws/unstable/sagemaker";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";

const { test } = Test.make({ providers: AWS.providers() });

const tags = ["provider:aws", "provider:aws:sagemaker", "live"];

// Model monitor configs are in public preview. Creating one needs a live
// SageMaker endpoint (billed by the hour) or account-wide Bedrock invocation
// logging, so these tests cover what the API answers without either: the
// typed not-found, and the rejection a deploy surfaces for a missing endpoint.

test.provider(
  "getModelMonitorConfig on a nonexistent config fails with ResourceNotFound",
  () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        preview.getModelMonitorConfig({
          ModelMonitorConfigNameOrArn: "alchemy-nonexistent-monitor-probe",
        }),
      );
      expect(error._tag).toBe("ResourceNotFound");
    }),
  { tags },
);

test.provider(
  "deploying a monitor for a missing endpoint fails and leaves nothing behind",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const { region, accountId } = yield* AWSEnvironment.current;
      const endpointName = "alchemy-nonexistent-monitor-endpoint";
      const exit = yield* Effect.exit(
        stack.deploy(
          ModelMonitorConfig("Monitor", {
            monitoringSource: { SageMakerEndpoint: { EndpointName: endpointName } },
            evalCriteria: {
              EvalCriteriaArn: `arn:aws:sagemaker:${region}:${accountId}:hub-content/alchemy-test-hub/JsonDoc/alchemy-test-criteria`,
              Sampling: { SamplingPercentage: 1, MaxRecords: 1 },
            },
            scheduleExpression: "rate(1 day)",
            roleArn: `arn:aws:iam::${accountId}:role/alchemy-nonexistent-monitor-role`,
          }),
        ),
      );
      const pretty = Exit.isFailure(exit) ? Cause.pretty(exit.cause) : "deploy succeeded";
      expect(pretty).toContain("ValidationException");
      expect(pretty).toContain(`Endpoint [${endpointName}] does not exist`);

      // Nothing is attached to the endpoint name the deploy asked for.
      const attached = yield* preview.listModelMonitorConfigs({
        TargetType: "SageMakerEndpoint",
        TargetName: endpointName,
      });
      expect(attached.ModelMonitorConfigSummaries).toEqual([]);

      yield* stack.destroy();
    }),
  { tags, timeout: 120_000 },
);
