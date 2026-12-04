import * as AWS from "@alchemy.run/aws";
import { AWSEnvironment } from "@alchemy.run/aws/Environment";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Core from "@alchemy.run/test/Core";
import * as sagemaker from "@distilled.cloud/aws/sagemaker";
import * as preview from "@distilled.cloud/aws/unstable/sagemaker";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Schedule from "effect/Schedule";
import SageMakerEvaluationFunctionLive, {
  monitorPrerequisites,
  SageMakerEvaluationFunction,
} from "./evaluation-handler";

const testOptions = { providers: AWS.providers() };
const { test, beforeAll, afterAll } = Test.make(testOptions);
const sharedStack = Core.scratchStack(testOptions, "SageMakerEvaluationBindings");

const readinessPolicy = Schedule.max([Schedule.fixed("2 seconds"), Schedule.recurs(75)]);

let baseUrl: string;
let leaderboardArn: string | undefined;

class TransientUpstream extends Data.TaggedError("TransientUpstream")<{
  readonly status: number;
  readonly body: string;
}> {}

// Retry only transient 5xx (cold re-inits); 4xx and assertion failures
// surface immediately.
const send = (request: HttpClientRequest.HttpClientRequest) =>
  HttpClient.execute(request).pipe(
    Effect.flatMap((response) =>
      response.status >= 500
        ? response.text.pipe(
            Effect.flatMap((body) =>
              Effect.fail(new TransientUpstream({ status: response.status, body })),
            ),
          )
        : Effect.succeed(response),
    ),
    Effect.retry({
      while: (e) => e._tag === "TransientUpstream",
      schedule: Schedule.max([Schedule.exponential("500 millis"), Schedule.recurs(6)]),
    }),
  );

const postJson = (path: string, body: unknown) =>
  send(
    HttpClientRequest.post(`${baseUrl}${path}`).pipe(HttpClientRequest.bodyJsonUnsafe(body)),
  ).pipe(Effect.flatMap((r) => r.json));

const getJson = (path: string) =>
  send(HttpClientRequest.get(`${baseUrl}${path}`)).pipe(Effect.flatMap((r) => r.json));

// A candidate's criteria ARN is only format-checked.
const criteriaArn = Effect.gen(function* () {
  const { region, accountId } = yield* AWSEnvironment.current;
  return `arn:aws:sagemaker:${region}:${accountId}:hub-content/alchemy-test-hub/JsonDoc/alchemy-test-criteria`;
});

describe(
  "SageMaker Evaluation Bindings",
  {
    tags: ["provider:aws", "provider:aws:lambda", "provider:aws:sagemaker", "live"],
  },
  () => {
    beforeAll(
      Effect.gen(function* () {
        yield* sharedStack.destroy();
        // Logging must be on before the monitor that reads it is created.
        yield* sharedStack.deploy(monitorPrerequisites);
        const attrs = yield* sharedStack.deploy(
          Effect.gen(function* () {
            return yield* SageMakerEvaluationFunction;
          }).pipe(Effect.provide(SageMakerEvaluationFunctionLive)),
        );
        expect(attrs.functionUrl).toBeTruthy();
        baseUrl = attrs.functionUrl!.replace(/\/+$/, "");

        yield* HttpClient.get(`${baseUrl}/health`).pipe(
          Effect.flatMap((response) =>
            response.status === 200
              ? Effect.succeed(response)
              : Effect.fail(new Error(`Function not ready: ${response.status}`)),
          ),
          Effect.retry({ schedule: readinessPolicy }),
        );
      }),
      { timeout: 480_000, exclusive: "aws:bedrock-invocation-logging" },
    );

    // A candidate the runtime added is still on the leaderboard: destroy
    // deletes it, then the leaderboard.
    afterAll(
      Effect.gen(function* () {
        yield* sharedStack.destroy();
        if (leaderboardArn !== undefined) {
          const gone = yield* Core.withProviders(
            sagemaker
              .getLeaderboard({ Arn: leaderboardArn })
              .pipe(Effect.catchTag("ResourceNotFound", () => Effect.succeed(undefined))),
            testOptions,
            "SageMakerEvaluationBindings",
          );
          expect(gone).toBeUndefined();
        }
      }),
      { timeout: 300_000, exclusive: "aws:bedrock-invocation-logging" },
    );

    describe("binding registration", () => {
      test.provider("all eight capabilities initialize in the runtime", () =>
        Effect.gen(function* () {
          const response = (yield* getJson("/bindings")) as { bound: string[] };
          expect(response.bound.sort()).toEqual(
            [
              "addCandidate",
              "deleteCandidate",
              "getCandidate",
              "getLeaderboard",
              "getModelMonitorConfig",
              "getModelMonitorExecution",
              "listCandidates",
              "listModelMonitorExecutions",
            ].sort(),
          );
        }),
      );
    });

    describe("GetLeaderboard", () => {
      test.provider("reads the bound leaderboard", () =>
        Effect.gen(function* () {
          const body = (yield* getJson("/leaderboard")) as {
            arn: string;
            requiredMetrics: unknown[];
          };
          expect(body.arn).toContain(":leaderboard/");
          expect(body.requiredMetrics).toEqual([
            { CriterionName: "correctness", MetricNames: ["score"] },
          ]);
        }),
      );
    });

    describe("AddCandidate + GetCandidate + ListCandidates + DeleteCandidate", () => {
      test.provider(
        "records runs on a candidate, ranks it, and removes one",
        () =>
          Effect.gen(function* () {
            const EvalCriteriaArn = yield* criteriaArn;
            const { arn } = (yield* getJson("/leaderboard")) as { arn: string };
            leaderboardArn = arn;

            const add = (modelRef: string, score: number, recordedAt: string) =>
              postJson("/add-candidate", {
                modelRef,
                evalCriteriaArn: EvalCriteriaArn,
                score,
                recordedAt,
              }).pipe(Effect.map((b) => (b as { candidateId: string }).candidateId));

            const low = yield* add("binding-model-low", 0.2, "2026-11-01T00:00:00Z");
            const high = yield* add("binding-model-high", 0.9, "2026-11-01T00:00:00Z");
            // The same config appends a run to the same candidate.
            const again = yield* add("binding-model-low", 0.4, "2026-11-02T00:00:00Z");
            expect(again).toBe(low);

            // out-of-band verification via distilled
            const observed = yield* sagemaker.getCandidate({
              LeaderboardArn: arn,
              CandidateId: low,
            });
            expect(observed.DisplayName).toBe("binding-model-low");
            expect((observed.EvaluationResults ?? []).length).toBe(2);

            const candidate = (yield* getJson(`/candidate?id=${low}`)) as { scores: number[] };
            expect(candidate.scores).toEqual([0.2, 0.4]);

            // The listing lags behind AddCandidate.
            const ranked = (yield* getJson("/candidates").pipe(
              Effect.repeat({
                schedule: Schedule.spaced("2 seconds"),
                until: (b): boolean => {
                  const ids = (b as { ids: string[] }).ids;
                  return ids.includes(low) && ids.includes(high);
                },
                times: 15,
              }),
            )) as { ids: string[] };
            expect(ranked.ids).toContain(high);
            expect(ranked.ids.indexOf(high)).toBeLessThan(ranked.ids.indexOf(low));

            // `high` stays for the stack's destroy to remove.
            yield* postJson("/delete-candidate", { id: low });
            const gone = yield* sagemaker
              .getCandidate({ LeaderboardArn: arn, CandidateId: low })
              .pipe(Effect.catchTag("ResourceNotFound", () => Effect.succeed(undefined)));
            expect(gone).toBeUndefined();
          }),
        { timeout: 90_000 },
      );
    });

    describe("GetModelMonitorConfig", () => {
      test.provider("reads the bound monitor", () =>
        Effect.gen(function* () {
          const body = (yield* getJson("/monitor")) as {
            name: string;
            status: string;
            schedule: string;
          };
          expect(body.status).toBe("Active");
          expect(body.schedule).toBe("rate(7 days)");

          // out-of-band verification via distilled
          const observed = yield* preview.getModelMonitorConfig({
            ModelMonitorConfigNameOrArn: body.name,
          });
          expect(observed.ScheduleConfig.ScheduleExpression).toBe("rate(7 days)");
        }),
      );
    });

    describe("ListModelMonitorExecutions + GetModelMonitorExecution", () => {
      test.provider("a new weekly monitor has no runs yet", () =>
        Effect.gen(function* () {
          const executions = (yield* getJson("/executions")) as { count: number };
          expect(executions.count).toBe(0);

          const execution = (yield* getJson("/execution?scheduledAt=2026-11-01T00:00:00Z")) as {
            found: boolean;
          };
          expect(execution.found).toBe(false);
        }),
      );
    });
  },
);
