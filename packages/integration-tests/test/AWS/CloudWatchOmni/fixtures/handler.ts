import * as CloudWatchOmni from "@alchemy.run/aws/CloudWatchOmni";
import * as IAM from "@alchemy.run/aws/IAM";
import * as Lambda from "@alchemy.run/aws/Lambda";
import * as Logs from "@alchemy.run/aws/Logs";
import * as Output from "alchemy/Output";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import path from "pathe";

const main = path.resolve(import.meta.dirname, "handler.ts");

export const LOOKUP_CSV = ["service,team", "checkout,payments", "search,discovery"].join("\n");

const text = (value: string | Redacted.Redacted<string>) =>
  Redacted.isRedacted(value) ? Redacted.value(value) : value;

export class CloudWatchOmniTestFunction extends Lambda.Function<Lambda.Function>()(
  "CloudWatchOmniTestFunction",
) {}

export default CloudWatchOmniTestFunction.make(
  {
    main,
    functionUrl: true,
  },
  Effect.gen(function* () {
    const lookup = yield* CloudWatchOmni.Lookup("BindingsLookup", {
      description: "alchemy cloudwatch omni bindings fixture",
      body: Redacted.make(LOOKUP_CSV),
    });

    // Results log groups must be under /aws/cloudwatch/experiments/. The
    // name is derived from the lookup's generated name, which is unique to
    // the stack and stage (the stage itself is deploy-only context, and
    // this effect re-runs at Lambda init).
    const results = yield* Logs.LogGroup("BindingsResults", {
      logGroupName: Output.interpolate`/aws/cloudwatch/experiments/${lookup.lookupName}`,
    });
    // arn:aws:logs:<region>:<account>:log-group:…
    const accountId = Output.map(results.logGroupArn, (arn) => arn.split(":")[4]!);
    const experiments = Output.map(results.logGroupArn, (arn) => {
      const [, partition, , region, account] = arn.split(":");
      return `arn:${partition}:cloudwatch:${region}:${account}:experiment/*`;
    });
    const resultLogGroups = Output.map(results.logGroupArn, (arn) => {
      const [, partition, , region, account] = arn.split(":");
      return `arn:${partition}:logs:${region}:${account}:log-group:/aws/cloudwatch/experiments/*`;
    });
    const role = yield* IAM.Role("BindingsExecutionRole", {
      assumeRolePolicyDocument: {
        Version: "2012-10-17",
        Statement: [
          {
            Effect: "Allow",
            Principal: { Service: "cloudwatch.amazonaws.com" },
            Action: ["sts:AssumeRole"],
            Condition: {
              StringEquals: { "aws:SourceAccount": accountId },
              ArnLike: { "aws:SourceArn": experiments },
            },
          },
        ],
      },
      inlinePolicies: {
        results: {
          Version: "2012-10-17",
          Statement: [
            { Effect: "Allow", Action: ["logs:DescribeLogGroups"], Resource: ["*"] },
            {
              Effect: "Allow",
              Action: ["logs:CreateLogGroup", "logs:CreateLogStream", "logs:PutLogEvents"],
              Resource: [resultLogGroups],
            },
          ],
        },
      },
    });
    const experiment = yield* CloudWatchOmni.Experiment("BindingsExperiment", {
      description: Redacted.make("alchemy cloudwatch omni bindings fixture"),
      target: {
        serviceName: "alchemy-test-bindings-agent",
        environment: "test",
        definition: { custom: {} },
      },
      dataset: {
        executionRoleArn: role.roleArn,
        resultsLogGroup: results.logGroupName,
      },
    });

    // --- lookup-scoped bindings ---
    const getLookup = yield* CloudWatchOmni.GetLookup(lookup);
    const getLookupData = yield* CloudWatchOmni.GetLookupData(lookup);

    // --- experiment-scoped bindings ---
    const getExperiment = yield* CloudWatchOmni.GetExperiment(experiment);
    const listRuns = yield* CloudWatchOmni.ListExperimentRuns(experiment);
    const getRun = yield* CloudWatchOmni.GetExperimentRun(experiment);
    const startRun = yield* CloudWatchOmni.StartExperimentRun(experiment);
    const putResults = yield* CloudWatchOmni.PutExperimentRunResults(experiment);
    const completeRun = yield* CloudWatchOmni.CompleteExperimentRun(experiment);
    const stopRun = yield* CloudWatchOmni.StopExperimentRun(experiment);

    const bound = {
      getLookup,
      getLookupData,
      getExperiment,
      listRuns,
      getRun,
      startRun,
      putResults,
      completeRun,
      stopRun,
    };

    // Report one scored case for a run this code "executed".
    const report = (runId: string) =>
      putResults({
        runId,
        run: {
          producer: { kind: "CUSTOM", name: "alchemy-bindings-test" },
          dataset: { source: "OTHER", name: "alchemy-golden-set", caseCount: 1 },
          evaluators: [{ evaluatorId: "correctness", ratingScale: "NUMERIC" }],
        },
        results: [
          {
            caseId: "case-1",
            executionStatus: "COMPLETED",
            turns: [
              {
                traceId: "0af7651916cd43dd8448eb211c80319c",
                input: Redacted.make("What is the refund window?"),
                output: Redacted.make("30 days."),
              },
            ],
            evaluators: [{ evaluatorId: "correctness", score: 1 }],
          },
        ],
      });

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.originalUrl);
        const pathname = url.pathname;
        const runId = url.searchParams.get("runId") ?? "";

        if (request.method === "GET" && pathname === "/bindings") {
          return yield* HttpServerResponse.json({ bound: Object.keys(bound) });
        }

        if (request.method === "GET" && pathname === "/lookup") {
          const result = yield* getLookup();
          return yield* HttpServerResponse.json({
            arn: result.arn,
            columns: result.columns,
            rowCount: result.rowCount,
          });
        }

        if (request.method === "GET" && pathname === "/lookup-data") {
          const result = yield* getLookupData();
          return yield* HttpServerResponse.json({ rows: text(result.rows) });
        }

        if (request.method === "GET" && pathname === "/experiment") {
          const result = yield* getExperiment();
          return yield* HttpServerResponse.json({
            experimentId: result.experiment.experimentId,
            serviceName: result.experiment.target.serviceName,
            runCount: result.experiment.runCount,
          });
        }

        if (request.method === "POST" && pathname === "/runs") {
          // Report a case, then complete the run.
          const written = yield* report(runId);
          const completed = yield* completeRun({ runId });
          return yield* HttpServerResponse.json({
            runCreated: written.runCreated,
            caseWrites: written.caseWrites.map((write) => write.caseId),
            status: completed.run.status,
            casesReported: completed.run.summary?.casesReported ?? null,
          });
        }

        if (request.method === "POST" && pathname === "/runs/stop") {
          // Report a case, then stop the run instead of completing it.
          yield* report(runId);
          const stopped = yield* stopRun({ runId, detail: Redacted.make("alchemy bindings test") });
          return yield* HttpServerResponse.json({
            status: stopped.run.status,
            statusReason: stopped.run.statusReason ?? null,
          });
        }

        if (request.method === "GET" && pathname === "/run") {
          const result = yield* getRun({ runId });
          return yield* HttpServerResponse.json({
            runId: result.run.runId,
            source: result.run.source,
            status: result.run.status,
          });
        }

        if (request.method === "GET" && pathname === "/runs") {
          const result = yield* listRuns({});
          return yield* HttpServerResponse.json({
            runIds: result.items.map((item) => item.runId),
          });
        }

        return yield* HttpServerResponse.json(
          { error: "Not found", method: request.method, pathname },
          { status: 404 },
        );
      }).pipe(
        // A grant that is still propagating answers 503, which the test
        // retries; any other failure answers 400 with the error, so a
        // failing case names its cause instead of timing out.
        Effect.catch((error) =>
          HttpServerResponse.json(
            { error: error._tag, message: "message" in error ? error.message : undefined },
            { status: error._tag === "AccessDeniedException" ? 503 : 400 },
          ),
        ),
        Effect.orDie,
      ),
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        CloudWatchOmni.GetLookupHttp,
        CloudWatchOmni.GetLookupDataHttp,
        CloudWatchOmni.GetExperimentHttp,
        CloudWatchOmni.ListExperimentRunsHttp,
        CloudWatchOmni.GetExperimentRunHttp,
        CloudWatchOmni.StartExperimentRunHttp,
        CloudWatchOmni.PutExperimentRunResultsHttp,
        CloudWatchOmni.CompleteExperimentRunHttp,
        CloudWatchOmni.StopExperimentRunHttp,
      ),
    ),
  ),
);
