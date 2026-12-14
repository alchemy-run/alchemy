import * as AWS from "@alchemy.run/aws";
import { Experiment } from "@alchemy.run/aws/CloudWatchOmni";
import { AWSEnvironment } from "@alchemy.run/aws/Environment";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as cloudwatch from "@distilled.cloud/aws/cloudwatch";
import * as omni from "@distilled.cloud/aws/cloudwatchomni";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";

const { test } = Test.make({ providers: AWS.providers() });

const tags = ["provider:aws", "provider:aws:cloudwatchomni", "live"];

// Ungated typed-error probe: the read and lookup paths depend on this tag.
test.provider(
  "getExperiment on an unknown id fails with ResourceNotFoundException",
  () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        omni.getExperiment({ experimentId: "exp-00000000000000000000000000" }),
      );
      expect(error._tag).toBe("ResourceNotFoundException");
    }),
  { tags },
);

const text = (value: string | Redacted.Redacted<string> | undefined) =>
  value !== undefined && Redacted.isRedacted(value) ? Redacted.value(value) : value;

const readTags = (experimentArn: string) =>
  cloudwatch
    .listTagsForResource({ ResourceARN: experimentArn })
    .pipe(Effect.map((r) => Object.fromEntries((r.Tags ?? []).map((t) => [t.Key, t.Value]))));

const assertExperimentGone = (experimentId: string) =>
  omni.getExperiment({ experimentId }).pipe(
    Effect.flatMap((r) =>
      Effect.fail(new Error(`experiment '${r.experiment.experimentId}' still exists`)),
    ),
    Effect.catchTag("ResourceNotFoundException", () => Effect.void),
    Effect.retry({ schedule: Schedule.max([Schedule.fixed("2 seconds"), Schedule.recurs(10)]) }),
  );

// The role runs execute as and the log group run records are written to.
// Results log groups must be under /aws/cloudwatch/experiments/.
const prerequisites = Effect.fn(function* (stage: string) {
  const { accountId, region } = yield* AWSEnvironment.current;
  const results = yield* AWS.Logs.LogGroup("Results", {
    logGroupName: `/aws/cloudwatch/experiments/alchemy-${stage}`,
  });
  const role = yield* AWS.IAM.Role("ExecutionRole", {
    assumeRolePolicyDocument: {
      Version: "2012-10-17",
      Statement: [
        {
          Effect: "Allow",
          Principal: { Service: "cloudwatch.amazonaws.com" },
          Action: ["sts:AssumeRole"],
          // The service refuses a role it could be tricked into assuming
          // for another account's experiment.
          Condition: {
            StringEquals: { "aws:SourceAccount": accountId },
            ArnLike: {
              "aws:SourceArn": `arn:aws:cloudwatch:${region}:${accountId}:experiment/*`,
            },
          },
        },
      ],
    },
    // The service checks, creates and writes the results log group as this role.
    inlinePolicies: {
      results: {
        Version: "2012-10-17",
        Statement: [
          { Effect: "Allow", Action: ["logs:DescribeLogGroups"], Resource: ["*"] },
          {
            Effect: "Allow",
            Action: ["logs:CreateLogGroup", "logs:CreateLogStream", "logs:PutLogEvents"],
            Resource: [
              `arn:aws:logs:${region}:${accountId}:log-group:/aws/cloudwatch/experiments/*`,
            ],
          },
        ],
      },
    },
  });
  return { results, role };
});

const program = (props: {
  stage: string;
  description: string;
  environment: string;
  traceLogGroups?: boolean;
  tags: Record<string, string>;
}) =>
  Effect.gen(function* () {
    const { results, role } = yield* prerequisites(props.stage);
    const experiment = yield* Experiment("Agent", {
      description: Redacted.make(props.description),
      target: {
        serviceName: "alchemy-test-agent",
        environment: props.environment,
        definition: { custom: {} },
      },
      dataset: {
        executionRoleArn: role.roleArn,
        resultsLogGroup: results.logGroupName,
        traceLogGroups: props.traceLogGroups ? [results.logGroupName] : undefined,
      },
      tags: props.tags,
    });
    return { experiment, logGroupName: results.logGroupName };
  });

test.provider(
  "create, update in place, replace on target change, destroy experiment",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      // CREATE — engine-generated deterministic name.
      const created = program({
        stage: stack.stage,
        description: "alchemy cloudwatch omni test experiment",
        environment: "test",
        tags: { fixture: "cloudwatch-omni-experiment" },
      });
      const { experiment, logGroupName } = yield* stack.deploy(created);

      expect(experiment.experimentId).toMatch(/^exp-/);
      expect(experiment.experimentArn).toContain(experiment.experimentId);

      // Out-of-band verification via distilled.
      const observed = yield* omni
        .getExperiment({ experimentId: experiment.experimentId })
        .pipe(Effect.map((r) => r.experiment));
      expect(observed.name).toBe(experiment.experimentName);
      expect(text(observed.description)).toBe("alchemy cloudwatch omni test experiment");
      expect(observed.target.serviceName).toBe("alchemy-test-agent");
      expect(observed.target.environment).toBe("test");
      expect(observed.experimentConfig.dataset.resultsLogGroup).toBe(logGroupName);
      const observedTags = yield* readTags(experiment.experimentArn);
      expect(observedTags.fixture).toBe("cloudwatch-omni-experiment");
      expect(observedTags["alchemy::id"]).toBe("Agent");

      // An unchanged redeploy plans no update.
      const unchanged = yield* stack.plan(created);
      expect(unchanged.resources.Agent?.action).toBe("noop");

      // UPDATE IN PLACE — new description, configuration and tag.
      const { experiment: updated } = yield* stack.deploy(
        program({
          stage: stack.stage,
          description: "alchemy cloudwatch omni test experiment (updated)",
          environment: "test",
          traceLogGroups: true,
          tags: { fixture: "cloudwatch-omni-experiment", updated: "true" },
        }),
      );

      expect(updated.experimentId).toBe(experiment.experimentId);
      const observedUpdated = yield* omni
        .getExperiment({ experimentId: updated.experimentId })
        .pipe(Effect.map((r) => r.experiment));
      expect(text(observedUpdated.description)).toBe(
        "alchemy cloudwatch omni test experiment (updated)",
      );
      expect(observedUpdated.experimentConfig.dataset.traceLogGroups).toEqual([logGroupName]);
      expect(observedUpdated.name).toBe(experiment.experimentName);
      expect((yield* readTags(updated.experimentArn)).updated).toBe("true");

      // REPLACE — the target is fixed at creation.
      const { experiment: replaced } = yield* stack.deploy(
        program({
          stage: stack.stage,
          description: "alchemy cloudwatch omni test experiment (replaced)",
          environment: "staging",
          tags: { fixture: "cloudwatch-omni-experiment" },
        }),
      );

      expect(replaced.experimentId).not.toBe(experiment.experimentId);
      yield* assertExperimentGone(experiment.experimentId);

      // DESTROY — and verify the experiment is gone out-of-band.
      yield* stack.destroy();
      yield* assertExperimentGone(replaced.experimentId);
    }),
  { tags, timeout: 180_000 },
);
