import * as Bedrock from "@alchemy.run/aws/Bedrock";
import { Role } from "@alchemy.run/aws/IAM/Role";
import * as Lambda from "@alchemy.run/aws/Lambda";
import { LogGroup } from "@alchemy.run/aws/Logs";
import * as SageMaker from "@alchemy.run/aws/SageMaker";
import * as Output from "alchemy/Output";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import path from "pathe";

const main = path.resolve(import.meta.dirname, "evaluation-handler.ts");

export class SageMakerEvaluationFunction extends Lambda.Function<Lambda.Function>()(
  "SageMakerEvaluationFunction",
) {}

/**
 * A monitor of a Bedrock model needs invocation logging, criteria in a hub,
 * and a role. Nothing in the monitor's props depends on the logging, so the
 * test deploys these first.
 */
export const monitorPrerequisites = Effect.gen(function* () {
  const logGroup = yield* LogGroup("EvaluationInvocationLogs", { retention: "1 day" });
  const loggingRole = yield* Role("EvaluationInvocationLoggingRole", {
    assumeRolePolicyDocument: {
      Version: "2012-10-17",
      Statement: [
        {
          Effect: "Allow",
          Principal: { Service: "bedrock.amazonaws.com" },
          Action: ["sts:AssumeRole"],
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
            Resource: [Output.interpolate`${logGroup.logGroupArn}:*`],
          },
        ],
      },
    },
  });
  const logging = yield* Bedrock.ModelInvocationLogging("EvaluationInvocationLogging", {
    cloudWatchConfig: { logGroupName: logGroup.logGroupName, roleArn: loggingRole.roleArn },
  });
  const hub = yield* SageMaker.Hub("EvaluationHub", {});
  const criteria = yield* SageMaker.EvaluationCriteria("EvaluationCorrectness", {
    hubName: hub.hubName,
    document: { CustomBenchmark: { Scorers: [{ BuiltInEvaluator: "Builtin.Correctness" }] } },
  });
  const monitorRole = yield* Role("EvaluationMonitorRole", {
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
  return { logging, criteria, monitorRole };
});

export default SageMakerEvaluationFunction.make(
  {
    main,
    functionUrl: true,
    timeout: Duration.seconds(30),
  },
  Effect.gen(function* () {
    const leaderboard = yield* SageMaker.Leaderboard("EvaluationLeaderboard", {
      requiredMetrics: [{ CriterionName: "correctness", MetricNames: ["score"] }],
    });
    const { criteria, monitorRole } = yield* monitorPrerequisites;
    const monitor = yield* SageMaker.ModelMonitorConfig("EvaluationMonitor", {
      monitoringSource: {
        BedrockModel: { ModelId: "amazon.nova-lite-v1:0" },
      },
      evalCriteria: {
        EvalCriteriaArn: criteria.evaluationCriteriaArn,
        Sampling: { SamplingPercentage: 1, MaxRecords: 10 },
      },
      scheduleExpression: "rate(7 days)",
      roleArn: monitorRole.roleArn,
    });

    const addCandidate = yield* SageMaker.AddCandidate(leaderboard);
    const getCandidate = yield* SageMaker.GetCandidate(leaderboard);
    const listCandidates = yield* SageMaker.ListCandidates(leaderboard);
    const deleteCandidate = yield* SageMaker.DeleteCandidate(leaderboard);
    const getLeaderboard = yield* SageMaker.GetLeaderboard(leaderboard);
    const getModelMonitorConfig = yield* SageMaker.GetModelMonitorConfig(monitor);
    const getModelMonitorExecution = yield* SageMaker.GetModelMonitorExecution(monitor);
    const listModelMonitorExecutions = yield* SageMaker.ListModelMonitorExecutions(monitor);

    const bound = {
      addCandidate,
      getCandidate,
      listCandidates,
      deleteCandidate,
      getLeaderboard,
      getModelMonitorConfig,
      getModelMonitorExecution,
      listModelMonitorExecutions,
    };

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.originalUrl);
        const pathname = url.pathname;

        if (request.method === "GET" && pathname === "/health") {
          return yield* HttpServerResponse.json({ ok: true });
        }

        if (request.method === "GET" && pathname === "/bindings") {
          return yield* HttpServerResponse.json({ bound: Object.keys(bound) });
        }

        if (request.method === "GET" && pathname === "/leaderboard") {
          const result = yield* getLeaderboard();
          return yield* HttpServerResponse.json({
            arn: result.Arn,
            requiredMetrics: result.RequiredMetrics ?? [],
          });
        }

        if (request.method === "POST" && pathname === "/add-candidate") {
          const body = (yield* request.json) as unknown as {
            modelRef: string;
            evalCriteriaArn: string;
            score: number;
            recordedAt: string;
          };
          const result = yield* addCandidate({
            DisplayName: body.modelRef,
            CandidateConfig: {
              CustomerModelConfig: {
                ModelRef: body.modelRef,
                EvalCriteriaArn: body.evalCriteriaArn,
              },
            },
            EvaluationResults: [
              {
                CriterionName: "correctness",
                Metrics: { score: body.score },
                RecordedAt: new Date(body.recordedAt),
              },
            ],
          });
          return yield* HttpServerResponse.json({ candidateId: result.CandidateId });
        }

        if (request.method === "GET" && pathname === "/candidate") {
          const result = yield* getCandidate({ CandidateId: url.searchParams.get("id") ?? "" });
          return yield* HttpServerResponse.json({
            scores: (result.EvaluationResults ?? []).map((r) => r.Metrics.score).sort(),
          });
        }

        if (request.method === "GET" && pathname === "/candidates") {
          const result = yield* listCandidates({
            SortBy: "METRIC",
            SortMetric: { CriterionName: "correctness", MetricName: "score" },
            SortOrder: "DESCENDING",
          });
          return yield* HttpServerResponse.json({
            ids: (result.Items ?? []).map((c) => c.CandidateId),
          });
        }

        if (request.method === "POST" && pathname === "/delete-candidate") {
          const body = (yield* request.json) as unknown as { id: string };
          yield* deleteCandidate({ CandidateId: body.id });
          return yield* HttpServerResponse.json({ success: true });
        }

        if (request.method === "GET" && pathname === "/monitor") {
          const result = yield* getModelMonitorConfig();
          return yield* HttpServerResponse.json({
            name: result.ModelMonitorConfigName,
            status: result.Status,
            schedule: result.ScheduleConfig.ScheduleExpression,
          });
        }

        if (request.method === "GET" && pathname === "/executions") {
          const result = yield* listModelMonitorExecutions({ MaxResults: 10 });
          return yield* HttpServerResponse.json({
            count: (result.ModelMonitorExecutionSummaries ?? []).length,
          });
        }

        if (request.method === "GET" && pathname === "/execution") {
          // A monitor scheduled weekly has no run at this time yet.
          const result = yield* getModelMonitorExecution({
            ScheduledAt: new Date(url.searchParams.get("scheduledAt") ?? ""),
          }).pipe(
            Effect.map((execution) => ({ found: true, status: execution.Status })),
            Effect.catchTag("ResourceNotFound", () =>
              Effect.succeed({ found: false, status: undefined }),
            ),
          );
          return yield* HttpServerResponse.json(result);
        }

        return yield* HttpServerResponse.json({ error: "Not found", pathname }, { status: 404 });
      }).pipe(Effect.orDie),
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        SageMaker.AddCandidateHttp,
        SageMaker.GetCandidateHttp,
        SageMaker.ListCandidatesHttp,
        SageMaker.DeleteCandidateHttp,
        SageMaker.GetLeaderboardHttp,
        SageMaker.GetModelMonitorConfigHttp,
        SageMaker.GetModelMonitorExecutionHttp,
        SageMaker.ListModelMonitorExecutionsHttp,
      ),
    ),
  ),
);
