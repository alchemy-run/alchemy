import * as AWS from "@alchemy.run/aws";
import { Dataset, OnlineEvaluationConfig } from "@alchemy.run/aws/BedrockAgentCore";
import { Role } from "@alchemy.run/aws/IAM/Role";
import { LogGroup } from "@alchemy.run/aws/Logs";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as control from "@distilled.cloud/aws/bedrock-agentcore-control";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";

const { test } = Test.make({ providers: AWS.providers() });

const tags = ["provider:aws", "provider:aws:bedrockagentcore", "live"];

const text = (value: string | Redacted.Redacted<string> | undefined) =>
  value === undefined ? undefined : Redacted.isRedacted(value) ? Redacted.value(value) : value;

// Ungated probes: the typed tags the read and delete paths depend on.
test.provider(
  "getDataset and getOnlineEvaluationConfig on nonexistent ids fail with ResourceNotFoundException",
  () =>
    Effect.gen(function* () {
      const dataset = yield* Effect.flip(
        control.getDataset({ datasetId: "alchemy_nonexistent_probe-0000000000" }),
      );
      expect(dataset._tag).toBe("ResourceNotFoundException");
      const config = yield* Effect.flip(
        control.getOnlineEvaluationConfig({
          onlineEvaluationConfigId: "alchemy_nonexistent_probe-0000000000",
        }),
      );
      expect(config._tag).toBe("ResourceNotFoundException");
    }),
  { tags },
);

test.provider(
  "a dataset is declared, its description changed in place, and deleted",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const program = (description: string) =>
        Dataset("RefundCases", {
          description,
          schemaType: "AGENTCORE_EVALUATION_PREDEFINED_V1",
          tags: { fixture: "agentcore-dataset" },
        });

      const first = yield* stack.deploy(program("first"));
      expect(first.datasetArn).toContain(":dataset/");
      expect(first.status).toBe("ACTIVE");
      expect((yield* control.getDataset({ datasetId: first.datasetId })).description).toBe("first");

      // The same again changes nothing.
      const unchanged = yield* stack.plan(program("first"));
      expect(unchanged.resources.RefundCases?.action).toBe("noop");

      // Another description is stored on the same dataset.
      const second = yield* stack.deploy(program("second"));
      expect(second.datasetId).toBe(first.datasetId);
      expect((yield* control.getDataset({ datasetId: first.datasetId })).description).toBe(
        "second",
      );

      yield* stack.destroy();
      const gone = yield* Effect.flip(control.getDataset({ datasetId: first.datasetId }));
      expect(gone._tag).toBe("ResourceNotFoundException");
    }),
  { timeout: 300_000, tags },
);

test.provider(
  "an online evaluation is declared, its sampling changed in place, switched off, and deleted",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const program = (options: { readonly percentage: number; readonly enabled: boolean }) =>
        Effect.gen(function* () {
          const logs = yield* LogGroup("AgentTraces", {});
          const role = yield* Role("EvaluationRole", {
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
            // The service reads the traces, calls the judge, and writes the scores.
            inlinePolicies: {
              evaluate: {
                Version: "2012-10-17",
                Statement: [
                  {
                    Effect: "Allow",
                    Action: [
                      "logs:*",
                      "bedrock:InvokeModel",
                      "bedrock:InvokeModelWithResponseStream",
                    ],
                    Resource: ["*"],
                  },
                ],
              },
            },
          });
          return yield* OnlineEvaluationConfig("Live", {
            description: `Samples ${options.percentage}%`,
            rule: { samplingConfig: { samplingPercentage: options.percentage } },
            dataSourceConfig: {
              cloudWatchLogs: {
                logGroupNames: [logs.logGroupName],
                serviceNames: ["support-agent"],
              },
            },
            evaluators: [{ evaluatorId: "Builtin.Helpfulness" }],
            evaluationExecutionRoleArn: role.roleArn,
            enabled: options.enabled,
          });
        });

      const first = yield* stack.deploy(program({ percentage: 10, enabled: true }));
      expect(first.onlineEvaluationConfigArn).toContain(":online-evaluation-config/");
      expect(first.status).toBe("ACTIVE");
      expect(first.executionStatus).toBe("ENABLED");

      // The same again changes nothing.
      const unchanged = yield* stack.plan(program({ percentage: 10, enabled: true }));
      expect(unchanged.resources.Live?.action).toBe("noop");

      // Another share, and switched off, on the same evaluation.
      const second = yield* stack.deploy(program({ percentage: 25, enabled: false }));
      expect(second.onlineEvaluationConfigId).toBe(first.onlineEvaluationConfigId);
      const stored = yield* control.getOnlineEvaluationConfig({
        onlineEvaluationConfigId: first.onlineEvaluationConfigId,
      });
      expect(stored.rule.samplingConfig.samplingPercentage).toBe(25);
      expect(stored.executionStatus).toBe("DISABLED");
      expect(text(stored.description)).toBe("Samples 25%");

      yield* stack.destroy();
      const gone = yield* Effect.flip(
        control.getOnlineEvaluationConfig({
          onlineEvaluationConfigId: first.onlineEvaluationConfigId,
        }),
      );
      expect(gone._tag).toBe("ResourceNotFoundException");
    }),
  { timeout: 600_000, tags },
);
