import * as AWS from "@alchemy.run/aws";
import { AWSEnvironment } from "@alchemy.run/aws/Environment";
import {
  Leaderboard,
  LeaderboardCandidate,
  type LeaderboardCandidateConfig,
  type LeaderboardEvaluationResult,
} from "@alchemy.run/aws/SageMaker";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as sagemaker from "@distilled.cloud/aws/sagemaker";
import * as Effect from "effect/Effect";

const { test } = Test.make({ providers: AWS.providers() });

const tags = ["provider:aws", "provider:aws:sagemaker", "live"];

const findLeaderboard = (arn: string) =>
  sagemaker
    .getLeaderboard({ Arn: arn })
    .pipe(Effect.catchTag("ResourceNotFound", () => Effect.succeed(undefined)));

const findCandidate = (leaderboardArn: string, candidateId: string) =>
  sagemaker
    .getCandidate({ LeaderboardArn: leaderboardArn, CandidateId: candidateId })
    .pipe(Effect.catchTag("ResourceNotFound", () => Effect.succeed(undefined)));

const scores = (candidate: sagemaker.GetCandidateResponse | undefined) =>
  (candidate?.EvaluationResults ?? []).map((result) => result.Metrics.score).sort();

// A candidate needs no real model: ModelRef is a free-form reference and
// SageMaker checks only the format of the evaluation criteria ARN.
const configFor = (region: string, accountId: string, modelRef: string) =>
  ({
    CustomerModelConfig: {
      ModelRef: modelRef,
      EvalCriteriaArn: `arn:aws:sagemaker:${region}:${accountId}:hub-content/alchemy-test-hub/JsonDoc/alchemy-test-criteria`,
      Dimensions: [
        { Key: "RAG_NUMBER_OF_RESULTS", Value: "5" },
        {
          Key: "RAG_KNOWLEDGE_BASE_ARN",
          Value: `arn:aws:bedrock:${region}:${accountId}:knowledge-base/ABCDEFGHIJ`,
        },
      ],
    },
  }) satisfies LeaderboardCandidateConfig;

const run1: LeaderboardEvaluationResult = {
  CriterionName: "correctness",
  Metrics: { score: 0.5, pass_rate: 0.4 },
  RecordedAt: "2026-11-01T00:00:00Z",
};
const run2: LeaderboardEvaluationResult = {
  CriterionName: "correctness",
  Metrics: { score: 0.9, pass_rate: 0.8 },
  RecordedAt: "2026-11-02T00:00:00Z",
  Producer: "EXTERNAL",
  SourceId: "run-2",
  SourceUrl: "https://evals.example.com/runs/2",
  References: { ticket: "EVAL-2" },
};

// Ungated typed-error probe: a missing candidate is ResourceNotFound.
test.provider(
  "getCandidate on a nonexistent candidate fails with ResourceNotFound",
  () =>
    Effect.gen(function* () {
      const { region, accountId } = yield* AWSEnvironment.current;
      const error = yield* Effect.flip(
        sagemaker.getCandidate({
          LeaderboardArn: `arn:aws:sagemaker:${region}:${accountId}:leaderboard/alchemy-nonexistent-probe`,
          CandidateId: "c-alchemy-nonexistent-probe",
        }),
      );
      expect(error._tag).toBe("ResourceNotFound");
    }),
  { tags },
);

test.provider(
  "add candidate, append a run, converge labels and dropped runs, replace on config change, destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const { region, accountId } = yield* AWSEnvironment.current;
      const config = configFor(region, accountId, "alchemy-test-model-v1");

      const program = (props: {
        candidateConfig: LeaderboardCandidateConfig;
        labels?: Record<string, string>;
        evaluationResults: LeaderboardEvaluationResult[];
      }) =>
        Effect.gen(function* () {
          const leaderboard = yield* Leaderboard("Board", {});
          const candidate = yield* LeaderboardCandidate("Candidate", {
            leaderboardArn: leaderboard.leaderboardArn,
            displayName: "Model v1",
            ...props,
          });
          return { leaderboard, candidate };
        });

      const first = { candidateConfig: config, labels: { team: "a" }, evaluationResults: [run1] };
      const { leaderboard, candidate } = yield* stack.deploy(program(first));
      const arn = leaderboard.leaderboardArn;
      expect(candidate.leaderboardArn).toBe(arn);
      expect(candidate.displayName).toBe("Model v1");
      expect(candidate.labels).toEqual({ team: "a" });

      // out-of-band verification via distilled
      const created = yield* findCandidate(arn, candidate.candidateId);
      expect(created?.DisplayName).toBe("Model v1");
      expect(created?.Labels).toEqual({ team: "a" });
      expect(created?.CandidateConfig?.CustomerModelConfig.ModelRef).toBe("alchemy-test-model-v1");
      expect(scores(created)).toEqual([0.5]);

      // An unchanged redeploy plans nothing, and deploying it adds nothing:
      // AddCandidate appends, so a blind re-add would duplicate the run.
      const unchanged = yield* stack.plan(program(first));
      expect(unchanged.resources.Candidate?.action).toBe("noop");

      // A new run is appended to the same candidate; the first run stays.
      const second = { ...first, evaluationResults: [run1, run2] };
      const { candidate: appended } = yield* stack.deploy(program(second));
      expect(appended.candidateId).toBe(candidate.candidateId);
      const afterAppend = yield* findCandidate(arn, candidate.candidateId);
      expect(scores(afterAppend)).toEqual([0.5, 0.9]);
      const external = afterAppend?.EvaluationResults?.find((r) => r.SourceId === "run-2");
      expect(external?.Producer).toBe("EXTERNAL");
      expect(external?.SourceUrl).toBe("https://evals.example.com/runs/2");
      expect(external?.References).toEqual({ ticket: "EVAL-2" });
      // Unchanged since the candidate was added: it was not re-added.
      expect(afterAppend?.CreationTime?.getTime()).toBe(created?.CreationTime?.getTime());

      // Labels change with no new run: converged without duplicating runs.
      const relabeled = { ...second, labels: { team: "b", stage: "canary" } };
      const { candidate: labeled } = yield* stack.deploy(program(relabeled));
      expect(labeled.candidateId).toBe(candidate.candidateId);
      expect(labeled.labels).toEqual({ team: "b", stage: "canary" });
      const afterLabels = yield* findCandidate(arn, candidate.candidateId);
      expect(afterLabels?.Labels).toEqual({ team: "b", stage: "canary" });
      expect(scores(afterLabels)).toEqual([0.5, 0.9]);

      // Dropping a run removes it from the candidate.
      const dropped = { ...relabeled, evaluationResults: [run2] };
      const { candidate: trimmed } = yield* stack.deploy(program(dropped));
      expect(trimmed.candidateId).toBe(candidate.candidateId);
      expect(scores(yield* findCandidate(arn, candidate.candidateId))).toEqual([0.9]);

      // The configuration is the identity: changing it REPLACES the
      // candidate, and the old one is deleted.
      const moved = {
        ...dropped,
        candidateConfig: configFor(region, accountId, "alchemy-test-model-v2"),
      };
      const { candidate: replaced } = yield* stack.deploy(program(moved));
      expect(replaced.candidateId).not.toBe(candidate.candidateId);
      const afterReplace = yield* findCandidate(arn, replaced.candidateId);
      expect(afterReplace?.CandidateConfig?.CustomerModelConfig.ModelRef).toBe(
        "alchemy-test-model-v2",
      );
      expect(yield* findCandidate(arn, candidate.candidateId)).toBeUndefined();

      // A leaderboard with candidates can't be deleted, so a clean destroy
      // proves the candidate went first.
      yield* stack.destroy();
      expect(yield* findCandidate(arn, replaced.candidateId)).toBeUndefined();
      expect(yield* findLeaderboard(arn)).toBeUndefined();
    }),
  { tags, timeout: 240_000 },
);

test.provider(
  "replacing the leaderboard moves its candidate to the new one",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const { region, accountId } = yield* AWSEnvironment.current;
      const config = configFor(region, accountId, "alchemy-test-model-move");

      const program = (description: string) =>
        Effect.gen(function* () {
          const leaderboard = yield* Leaderboard("MovingBoard", { description });
          const candidate = yield* LeaderboardCandidate("MovingCandidate", {
            leaderboardArn: leaderboard.leaderboardArn,
            candidateConfig: config,
            evaluationResults: [run1],
          });
          return { leaderboard, candidate };
        });

      const before = yield* stack.deploy(program("first"));
      const after = yield* stack.deploy(program("second"));
      expect(after.leaderboard.leaderboardArn).not.toBe(before.leaderboard.leaderboardArn);
      expect(after.candidate.leaderboardArn).toBe(after.leaderboard.leaderboardArn);

      const moved = yield* findCandidate(
        after.leaderboard.leaderboardArn,
        after.candidate.candidateId,
      );
      expect(scores(moved)).toEqual([0.5]);
      // The old leaderboard could only be deleted once its candidate was.
      expect(yield* findLeaderboard(before.leaderboard.leaderboardArn)).toBeUndefined();

      yield* stack.destroy();
      expect(yield* findLeaderboard(after.leaderboard.leaderboardArn)).toBeUndefined();
    }),
  { tags, timeout: 240_000 },
);
