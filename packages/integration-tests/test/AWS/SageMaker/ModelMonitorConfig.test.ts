import * as AWS from "@alchemy.run/aws";
import { ModelInvocationLogging } from "@alchemy.run/aws/Bedrock";
import { AWSEnvironment } from "@alchemy.run/aws/Environment";
import { Role } from "@alchemy.run/aws/IAM/Role";
import { LogGroup } from "@alchemy.run/aws/Logs";
import { EvaluationCriteria, Hub, ModelMonitorConfig } from "@alchemy.run/aws/SageMaker";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as bedrock from "@distilled.cloud/aws/bedrock";
import * as sagemaker from "@distilled.cloud/aws/sagemaker";
import * as preview from "@distilled.cloud/aws/unstable/sagemaker";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";

const { test } = Test.make({ providers: AWS.providers() });

const tags = ["provider:aws", "provider:aws:sagemaker", "live"];

// Model monitor configs are in public preview. A monitor needs a live
// SageMaker endpoint (billed by the hour) or Bedrock invocation logging, so
// the lifecycle monitors a Bedrock model with logging turned on by the stack,
// scored against criteria the stack stores in its own hub.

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

const findMonitor = (name: string) =>
  preview
    .getModelMonitorConfig({ ModelMonitorConfigNameOrArn: name })
    .pipe(Effect.catchTag("ResourceNotFound", () => Effect.succeed(undefined)));

const tagsOf = (arn: string) =>
  sagemaker
    .listTags({ ResourceArn: arn })
    .pipe(Effect.map((r) => Object.fromEntries((r.Tags ?? []).map((t) => [t.Key, t.Value]))));

test.provider(
  "monitor a Bedrock model: create, update in place, pause, replace on source change, destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const { region, accountId } = yield* AWSEnvironment.current;

      // Bedrock logs every invocation to a log group, written by its own role;
      // the criteria lives in a private hub.
      const prerequisites = Effect.gen(function* () {
        const hub = yield* Hub("EvalHub", { description: "alchemy model monitor test" });
        const criteria = yield* EvaluationCriteria("Correctness", {
          hubName: hub.hubName,
          document: {
            CustomBenchmark: { Scorers: [{ BuiltInEvaluator: "Builtin.Correctness" }] },
          },
        });
        const logGroup = yield* LogGroup("InvocationLogs", { retention: "1 day" });
        const loggingRole = yield* Role("InvocationLoggingRole", {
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
        yield* ModelInvocationLogging("InvocationLogging", {
          cloudWatchConfig: { logGroupName: logGroup.logGroupName, roleArn: loggingRole.roleArn },
        });
        const monitorRole = yield* Role("MonitorRole", {
          assumeRolePolicyDocument: {
            Version: "2012-10-17",
            Statement: [
              {
                Effect: "Allow",
                Principal: { Service: "sagemaker.amazonaws.com" },
                Action: ["sts:AssumeRole"],
              },
            ],
          },
        });
        return { criteria, monitorRole };
      });

      const program = (props: {
        requestMetadata: Record<string, string>;
        scheduleExpression: string;
        samplingPercentage: number;
        enabled?: boolean;
        tags: Record<string, string>;
      }) =>
        Effect.gen(function* () {
          const { criteria, monitorRole } = yield* prerequisites;
          const monitor = yield* ModelMonitorConfig("Monitor", {
            monitoringSource: {
              BedrockModel: {
                ModelId: "amazon.nova-lite-v1:0",
                RequestMetadata: props.requestMetadata,
              },
            },
            evalCriteria: {
              EvalCriteriaArn: criteria.evaluationCriteriaArn,
              Sampling: { SamplingPercentage: props.samplingPercentage, MaxRecords: 10 },
            },
            scheduleExpression: props.scheduleExpression,
            roleArn: monitorRole.roleArn,
            enabled: props.enabled,
            tags: props.tags,
          });
          return { monitor };
        });

      // Logging is on before the monitor that reads it is created.
      const { criteria } = yield* stack.deploy(prerequisites);
      expect(criteria.evaluationCriteriaArn).toContain(":hub-content/");
      expect(criteria.evaluationCriteriaArn).toMatch(/\/JsonDoc\/.+\/1\.0\.0$/);
      const enabled = yield* bedrock.getModelInvocationLoggingConfiguration({});
      expect(enabled.loggingConfig?.cloudWatchConfig?.logGroupName).toBeDefined();

      const first = {
        requestMetadata: { app: "alchemy-test" },
        scheduleExpression: "rate(1 day)",
        samplingPercentage: 1,
        tags: { purpose: "alchemy-test", drop: "me" },
      };
      const { monitor } = yield* stack.deploy(program(first));
      expect(monitor.status).toBe("Active");

      // out-of-band verification via distilled
      const created = yield* findMonitor(monitor.modelMonitorConfigName);
      expect(created?.ModelMonitorConfigArn).toBe(monitor.modelMonitorConfigArn);
      expect(created?.MonitoringSource.BedrockModel?.ModelId).toBe("amazon.nova-lite-v1:0");
      expect(created?.MonitoringSource.BedrockModel?.RequestMetadata).toEqual({
        app: "alchemy-test",
      });
      expect(created?.ScheduleConfig.ScheduleExpression).toBe("rate(1 day)");
      const createdTags = yield* tagsOf(monitor.modelMonitorConfigArn);
      expect(createdTags["alchemy::id"]).toBe("Monitor");
      expect(createdTags.drop).toBe("me");

      // An unchanged redeploy plans nothing.
      const unchanged = yield* stack.plan(program(first));
      expect(unchanged.resources.Monitor?.action).toBe("noop");

      // Schedule, sampling, pause and tags update the same monitor.
      const paused = {
        ...first,
        scheduleExpression: "rate(7 days)",
        samplingPercentage: 5,
        enabled: false,
        tags: { purpose: "alchemy-test", added: "yes" },
      };
      const { monitor: updated } = yield* stack.deploy(program(paused));
      expect(updated.modelMonitorConfigArn).toBe(monitor.modelMonitorConfigArn);
      expect(updated.status).toBe("Inactive");
      const afterUpdate = yield* findMonitor(monitor.modelMonitorConfigName);
      expect(afterUpdate?.Status).toBe("Inactive");
      expect(afterUpdate?.ScheduleConfig.ScheduleExpression).toBe("rate(7 days)");
      const evaluated =
        afterUpdate?.EvaluationConfig?.EvalCriteria ??
        afterUpdate?.EvaluationConfig?.EvalCriteriaList?.[0];
      expect(evaluated?.Sampling?.SamplingPercentage).toBe(5);
      const updatedTags = yield* tagsOf(monitor.modelMonitorConfigArn);
      expect(updatedTags.added).toBe("yes");
      expect(updatedTags.drop).toBeUndefined();

      // Resuming turns the schedule back on.
      const { monitor: resumed } = yield* stack.deploy(program({ ...paused, enabled: true }));
      expect(resumed.status).toBe("Active");
      expect((yield* findMonitor(monitor.modelMonitorConfigName))?.Status).toBe("Active");

      // The source is fixed: changing it REPLACES the monitor.
      const { monitor: replaced } = yield* stack.deploy(
        program({ ...paused, enabled: true, requestMetadata: { app: "alchemy-test-2" } }),
      );
      expect(replaced.modelMonitorConfigArn).not.toBe(monitor.modelMonitorConfigArn);
      const afterReplace = yield* findMonitor(replaced.modelMonitorConfigName);
      expect(afterReplace?.MonitoringSource.BedrockModel?.RequestMetadata).toEqual({
        app: "alchemy-test-2",
      });
      expect(replaced.modelMonitorConfigName).not.toBe(monitor.modelMonitorConfigName);
      expect(yield* findMonitor(monitor.modelMonitorConfigName)).toBeUndefined();

      yield* stack.destroy();
      expect(yield* findMonitor(replaced.modelMonitorConfigName)).toBeUndefined();
      const disabled = yield* bedrock.getModelInvocationLoggingConfiguration({});
      expect(disabled.loggingConfig).toBeUndefined();
      const hubs = yield* sagemaker.listHubs({});
      expect(
        (hubs.HubSummaries ?? []).some((hub) =>
          criteria.evaluationCriteriaArn.includes(`/${hub.HubName}/`),
        ),
      ).toBe(false);
    }),
  { tags, timeout: 240_000, exclusive: "aws:bedrock-invocation-logging" },
);
