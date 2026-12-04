import * as AWS from "@alchemy.run/aws";
import { AWSEnvironment } from "@alchemy.run/aws/Environment";
import { Leaderboard, LeaderboardCandidate } from "@alchemy.run/aws/SageMaker";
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

const tagsOf = (arn: string) =>
  sagemaker
    .listTags({ ResourceArn: arn })
    .pipe(Effect.map((r) => Object.fromEntries((r.Tags ?? []).map((t) => [t.Key, t.Value]))));

// Ungated typed-error probe: a missing leaderboard is ResourceNotFound, the
// tag every lifecycle operation relies on.
test.provider(
  "getLeaderboard on a nonexistent leaderboard fails with ResourceNotFound",
  () =>
    Effect.gen(function* () {
      const { region, accountId } = yield* AWSEnvironment.current;
      const error = yield* Effect.flip(
        sagemaker.getLeaderboard({
          Arn: `arn:aws:sagemaker:${region}:${accountId}:leaderboard/alchemy-nonexistent-probe`,
        }),
      );
      expect(error._tag).toBe("ResourceNotFound");
    }),
  { tags },
);

test.provider(
  "create leaderboard, update tags in place, replace on description change, destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const program = (props: { description: string; tags: Record<string, string> }) =>
        Effect.gen(function* () {
          const leaderboard = yield* Leaderboard("TestLeaderboard", {
            description: props.description,
            requiredMetrics: [
              { CriterionName: "correctness", MetricNames: ["score", "pass_rate"] },
            ],
            tags: props.tags,
          });
          return { leaderboard };
        });

      const first = { description: "first", tags: { purpose: "alchemy-test", drop: "me" } };
      const { leaderboard } = yield* stack.deploy(program(first));
      expect(leaderboard.leaderboardArn).toContain(":leaderboard/");
      expect(leaderboard.type).toBe("CUSTOMER_MODEL");

      // out-of-band verification via distilled
      const observed = yield* findLeaderboard(leaderboard.leaderboardArn);
      expect(observed?.Name).toBe(leaderboard.leaderboardName);
      expect(observed?.Type).toBe("CUSTOMER_MODEL");
      expect(observed?.Description).toBe("first");
      expect(observed?.RequiredMetrics).toEqual([
        { CriterionName: "correctness", MetricNames: ["score", "pass_rate"] },
      ]);
      const created = yield* tagsOf(leaderboard.leaderboardArn);
      expect(created["alchemy::id"]).toBe("TestLeaderboard");
      expect(created.purpose).toBe("alchemy-test");
      expect(created.drop).toBe("me");

      // An unchanged redeploy plans nothing.
      const unchanged = yield* stack.plan(program(first));
      expect(unchanged.resources.TestLeaderboard?.action).toBe("noop");

      // Tags are the one mutable aspect: same leaderboard, tags converged.
      const retagged = { description: "first", tags: { purpose: "alchemy-test", added: "yes" } };
      const { leaderboard: updated } = yield* stack.deploy(program(retagged));
      expect(updated.leaderboardArn).toBe(leaderboard.leaderboardArn);
      const synced = yield* tagsOf(leaderboard.leaderboardArn);
      expect(synced.added).toBe("yes");
      expect(synced.drop).toBeUndefined();
      expect(synced["alchemy::id"]).toBe("TestLeaderboard");

      // There is no UpdateLeaderboard: a description change must REPLACE.
      const { leaderboard: replaced } = yield* stack.deploy(
        program({ ...retagged, description: "second" }),
      );
      expect(replaced.leaderboardArn).not.toBe(leaderboard.leaderboardArn);
      expect((yield* findLeaderboard(replaced.leaderboardArn))?.Description).toBe("second");
      expect(yield* findLeaderboard(leaderboard.leaderboardArn)).toBeUndefined();

      yield* stack.destroy();
      expect(yield* findLeaderboard(replaced.leaderboardArn)).toBeUndefined();
    }),
  { tags, timeout: 180_000 },
);

test.provider(
  "a looked-up leaderboard takes a candidate and survives the destroy of its consumer",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const { region, accountId } = yield* AWSEnvironment.current;
      const candidateConfig = {
        CustomerModelConfig: {
          ModelRef: "alchemy-test-model-lookup",
          EvalCriteriaArn: `arn:aws:sagemaker:${region}:${accountId}:hub-content/alchemy-test-hub/JsonDoc/alchemy-test-criteria`,
        },
      };

      const owner = Effect.gen(function* () {
        return yield* Leaderboard("Standing", {});
      });
      const standing = yield* stack.deploy(owner);

      // The same stack keeps the leaderboard and adds a candidate that finds
      // it by name instead of by reference.
      const { candidate } = yield* stack.deploy(
        Effect.gen(function* () {
          yield* owner;
          const found = Leaderboard.lookup({ name: standing.leaderboardName });
          const candidate = yield* LeaderboardCandidate("LookedUp", {
            leaderboardArn: found.leaderboardArn,
            candidateConfig,
            evaluationResults: [
              {
                CriterionName: "correctness",
                Metrics: { score: 0.5 },
                RecordedAt: "2026-11-01T00:00:00Z",
              },
            ],
          });
          return { candidate };
        }),
      );
      expect(candidate.leaderboardArn).toBe(standing.leaderboardArn);
      const observed = yield* sagemaker.getCandidate({
        LeaderboardArn: standing.leaderboardArn,
        CandidateId: candidate.candidateId,
      });
      expect(observed.CandidateConfig?.CustomerModelConfig.ModelRef).toBe(
        "alchemy-test-model-lookup",
      );

      yield* stack.destroy();
      expect(yield* findLeaderboard(standing.leaderboardArn)).toBeUndefined();
    }),
  { tags, timeout: 180_000 },
);
