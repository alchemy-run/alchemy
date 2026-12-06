import * as sagemaker from "@distilled.cloud/aws/sagemaker";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as EffectStream from "effect/Stream";
import type { Providers } from "../Providers.ts";

export class LeaderboardCandidateInvalidProps extends Data.TaggedError(
  "LeaderboardCandidateInvalidProps",
)<{
  readonly message: string;
  readonly cause?: unknown;
}> {}

export class LeaderboardCandidateUnexpectedResponse extends Data.TaggedError(
  "LeaderboardCandidateUnexpectedResponse",
)<{
  readonly message: string;
  readonly cause?: unknown;
}> {}

/**
 * A key-value pair that, with the other fields of the model configuration,
 * identifies a candidate.
 */
export interface LeaderboardCandidateDimension {
  /**
   * The dimension key, in upper snake case. SageMaker accepts
   * `RAG_KNOWLEDGE_BASE_ARN`, `RAG_PROMPT_TEMPLATE_ARN`,
   * `RAG_NUMBER_OF_RESULTS` and `PROMPT_TEMPLATE_ARN`.
   */
  Key: string;
  /**
   * The dimension value. It can't contain `|` or whitespace.
   */
  Value: string;
}

/**
 * The configuration of a candidate that is one of your models. Every field
 * is part of the candidate's identity.
 */
export interface LeaderboardCustomerModelConfig {
  /**
   * A reference to the model that was evaluated, such as a model package
   * ARN or a model identifier.
   */
  ModelRef: string;
  /**
   * ARN of the evaluation criteria the candidate was evaluated with: a
   * SageMaker hub content document of type `JsonDoc`, optionally versioned
   * (`arn:aws:sagemaker:<region>:<account>:hub-content/<hub>/JsonDoc/<name>/1.0.0`).
   * SageMaker checks the format, not that the document exists.
   */
  EvalCriteriaArn: string;
  /**
   * The dataset the candidate was evaluated on: the ARN of a SageMaker hub
   * content `DataSet`, or an S3 URI.
   */
  DatasetArn?: string;
  /**
   * ARN of the prompt template used with the model: a SageMaker hub content
   * document or an Amazon Bedrock prompt.
   */
  PromptTemplateArn?: string;
  /**
   * Additional key-value pairs that define the candidate, such as its RAG
   * knowledge base. Each key can appear once.
   */
  Dimensions?: LeaderboardCandidateDimension[];
}

/**
 * The configuration that identifies a candidate.
 */
export interface LeaderboardCandidateConfig {
  /**
   * The configuration of a candidate that is one of your models.
   */
  CustomerModelConfig: LeaderboardCustomerModelConfig;
}

/**
 * The result of evaluating a candidate against one evaluation criterion.
 */
export interface LeaderboardEvaluationResult {
  /**
   * Name of the evaluation criterion.
   */
  CriterionName: string;
  /**
   * The metric values for the criterion, by metric name.
   */
  Metrics: Record<string, number>;
  /**
   * When the result was produced, as an ISO 8601 timestamp with second
   * precision. SageMaker ranks a candidate by its most recent run.
   */
  RecordedAt: string;
  /**
   * The source that produced the result.
   */
  Producer?: sagemaker.LeaderboardCandidateProducer;
  /**
   * The ID the producer's system (such as MLflow) gave the evaluation run.
   */
  SourceId?: string;
  /**
   * An `https://` URL where the evaluation run can be viewed.
   */
  SourceUrl?: string;
  /**
   * Key-value pairs that link the result to related resources.
   */
  References?: Record<string, string>;
}

export interface LeaderboardCandidateProps {
  /**
   * ARN of the leaderboard the candidate is on. Changing it replaces the
   * candidate.
   */
  leaderboardArn: string;
  /**
   * The configuration that identifies the candidate. SageMaker derives the
   * candidate ID from it, so changing it replaces the candidate.
   */
  candidateConfig: LeaderboardCandidateConfig;
  /**
   * A display name for the candidate. SageMaker only sets it when the
   * candidate is created, so changing it deletes the candidate and adds it
   * again.
   */
  displayName?: string;
  /**
   * Key-value pairs that describe the candidate. They are not part of its
   * identity.
   * @default {}
   */
  labels?: Record<string, string>;
  /**
   * The evaluation results of the candidate, at least one. Results you add
   * are appended to the candidate. SageMaker can't remove a single result,
   * so removing or changing one deletes the candidate and adds it again.
   * Results added outside this resource (by MLflow, for example) are left
   * in place.
   */
  evaluationResults: LeaderboardEvaluationResult[];
}

export interface LeaderboardCandidate extends Resource<
  "AWS.SageMaker.LeaderboardCandidate",
  LeaderboardCandidateProps,
  {
    /**
     * The ID SageMaker derived from the candidate's configuration.
     */
    candidateId: string;
    /**
     * ARN of the leaderboard the candidate is on.
     */
    leaderboardArn: string;
    /**
     * The display name of the candidate.
     */
    displayName: string | undefined;
    /**
     * The labels of the candidate.
     */
    labels: Record<string, string>;
  },
  never,
  Providers
> {}

/**
 * A candidate on a SageMaker leaderboard: one model configuration and the
 * evaluation metrics recorded for it. SageMaker derives the candidate's ID
 * from its configuration, so the same configuration is always the same
 * candidate on a leaderboard.
 *
 * ### Adding Candidates
 * **Example:** Candidate with One Evaluation Result
 * ```typescript
 * import * as AWS from "@alchemy.run/aws";
 *
 * const leaderboard = yield* AWS.SageMaker.Leaderboard("Support", {});
 *
 * const candidate = yield* AWS.SageMaker.LeaderboardCandidate("NovaLite", {
 *   leaderboardArn: leaderboard.leaderboardArn,
 *   displayName: "Nova Lite",
 *   candidateConfig: {
 *     CustomerModelConfig: {
 *       ModelRef: "amazon.nova-lite-v1:0",
 *       EvalCriteriaArn: criteriaArn,
 *     },
 *   },
 *   evaluationResults: [
 *     {
 *       CriterionName: "correctness",
 *       Metrics: { score: 0.91, pass_rate: 0.88 },
 *       RecordedAt: "2026-11-30T00:00:00Z",
 *     },
 *   ],
 * });
 * ```
 *
 * **Example:** Labels and a Link to the Evaluation Run
 * ```typescript
 * const candidate = yield* AWS.SageMaker.LeaderboardCandidate("NovaLite", {
 *   leaderboardArn: leaderboard.leaderboardArn,
 *   labels: { team: "support", stage: "canary" },
 *   candidateConfig: {
 *     CustomerModelConfig: {
 *       ModelRef: "amazon.nova-lite-v1:0",
 *       EvalCriteriaArn: criteriaArn,
 *       DatasetArn: "s3://my-evals/support/golden.jsonl",
 *     },
 *   },
 *   evaluationResults: [
 *     {
 *       CriterionName: "correctness",
 *       Metrics: { score: 0.91 },
 *       RecordedAt: "2026-11-30T00:00:00Z",
 *       Producer: "EXTERNAL",
 *       SourceId: "run-42",
 *       SourceUrl: "https://evals.example.com/runs/42",
 *     },
 *   ],
 * });
 * ```
 *
 * ### Recording New Runs
 * **Example:** Append a Later Evaluation Run
 * ```typescript
 * const candidate = yield* AWS.SageMaker.LeaderboardCandidate("NovaLite", {
 *   leaderboardArn: leaderboard.leaderboardArn,
 *   candidateConfig,
 *   evaluationResults: [
 *     { CriterionName: "correctness", Metrics: { score: 0.91 }, RecordedAt: "2026-11-30T00:00:00Z" },
 *     // added on a later deploy: appended, the first result stays
 *     { CriterionName: "correctness", Metrics: { score: 0.94 }, RecordedAt: "2026-12-07T00:00:00Z" },
 *   ],
 * });
 * ```
 *
 * @resource
 */
export const LeaderboardCandidate = Resource<LeaderboardCandidate>(
  "AWS.SageMaker.LeaderboardCandidate",
);

const sorted = <V>(record: Record<string, V> | undefined) =>
  Object.entries(record ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

/** The fields SageMaker derives a candidate's ID from, in a stable order. */
const configKey = (config: {
  CustomerModelConfig?:
    | {
        ModelRef?: string | undefined;
        EvalCriteriaArn?: string | undefined;
        DatasetArn?: string | undefined;
        PromptTemplateArn?: string | undefined;
        Dimensions?: { Key?: string | undefined; Value?: string | undefined }[] | undefined;
      }
    | undefined;
}) => {
  const model = config.CustomerModelConfig ?? {};
  return JSON.stringify([
    model.ModelRef ?? "",
    model.EvalCriteriaArn ?? "",
    model.DatasetArn ?? "",
    model.PromptTemplateArn ?? "",
    (model.Dimensions ?? [])
      .map((dimension) => [dimension.Key ?? "", dimension.Value ?? ""])
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  ]);
};

/** Identifies one evaluation result, at the second precision SageMaker stores. */
const resultKey = (result: {
  CriterionName?: string | undefined;
  Metrics?: Record<string, number | undefined> | undefined;
  RecordedAt?: Date | undefined;
  Producer?: string | undefined;
  SourceId?: string | undefined;
  SourceUrl?: string | undefined;
  References?: Record<string, string | undefined> | undefined;
}) =>
  JSON.stringify([
    result.CriterionName ?? "",
    sorted(result.Metrics),
    result.RecordedAt ? Math.floor(result.RecordedAt.getTime() / 1000) : 0,
    result.Producer ?? "",
    result.SourceId ?? "",
    result.SourceUrl ?? "",
    sorted(result.References),
  ]);

/** Parse the declared results, one per distinct key. */
const toResults = Effect.fn(function* (results: LeaderboardEvaluationResult[]) {
  const byKey = new Map<string, sagemaker.LeaderboardEvaluationResult>();
  for (const result of results) {
    const recordedAt = DateTime.make(result.RecordedAt);
    if (recordedAt._tag === "None") {
      return yield* new LeaderboardCandidateInvalidProps({
        message: `evaluationResults: RecordedAt "${result.RecordedAt}" is not an ISO 8601 timestamp`,
      });
    }
    const parsed = { ...result, RecordedAt: DateTime.toDateUtc(recordedAt.value) };
    byKey.set(resultKey(parsed), parsed);
  }
  return byKey;
});

const labelsOf = (labels: Record<string, string | undefined> | undefined) =>
  Object.fromEntries(
    Object.entries(labels ?? {}).flatMap(([key, value]) =>
      value !== undefined ? [[key, value]] : [],
    ),
  );

const getCandidateOrUndefined = (leaderboardArn: string, candidateId: string) =>
  sagemaker
    .getCandidate({ LeaderboardArn: leaderboardArn, CandidateId: candidateId })
    .pipe(Effect.catchTag("ResourceNotFound", () => Effect.undefined));

/**
 * Find a candidate by its configuration when its ID isn't known yet (lost
 * state). Stops at the first match. ListCandidates lags AddCandidate by a
 * short time, so a miss is not proof the candidate is absent.
 */
const findCandidateId = (leaderboardArn: string, config: LeaderboardCandidateConfig) =>
  sagemaker.listCandidates.items({ LeaderboardArn: leaderboardArn }).pipe(
    EffectStream.filter(
      (candidate) =>
        candidate.CandidateId !== undefined &&
        candidate.CandidateConfig !== undefined &&
        configKey(candidate.CandidateConfig) === configKey(config),
    ),
    EffectStream.runHead,
    Effect.map((found) => (found._tag === "Some" ? found.value.CandidateId : undefined)),
    Effect.catchTag("ResourceNotFound", () => Effect.undefined),
  );

const toAttrs = (
  leaderboardArn: string,
  candidateId: string,
  candidate: sagemaker.GetCandidateResponse,
): LeaderboardCandidate["Attributes"] => ({
  candidateId: candidate.CandidateId ?? candidateId,
  leaderboardArn: candidate.LeaderboardArn ?? leaderboardArn,
  displayName: candidate.DisplayName,
  labels: labelsOf(candidate.Labels),
});

const deleteCandidateIfExists = (leaderboardArn: string, candidateId: string) =>
  sagemaker
    .deleteCandidate({ LeaderboardArn: leaderboardArn, CandidateId: candidateId })
    .pipe(Effect.catchTag("ResourceNotFound", () => Effect.void));

export const LeaderboardCandidateProvider = () =>
  Provider.effect(
    LeaderboardCandidate,
    Effect.gen(function* () {
      return {
        stables: ["candidateId", "leaderboardArn"],
        list: () =>
          sagemaker.listLeaderboards.items({}).pipe(
            EffectStream.flatMap((leaderboard) =>
              leaderboard.Arn === undefined
                ? EffectStream.empty
                : sagemaker.listCandidates.items({ LeaderboardArn: leaderboard.Arn }).pipe(
                    EffectStream.map((candidate) => ({ arn: leaderboard.Arn!, candidate })),
                    // The leaderboard was deleted between the two listings.
                    EffectStream.catchTag("ResourceNotFound", () => EffectStream.empty),
                  ),
            ),
            EffectStream.runCollect,
            Effect.map((chunk) =>
              Array.from(chunk).flatMap(({ arn, candidate }) =>
                candidate.CandidateId !== undefined
                  ? [
                      {
                        candidateId: candidate.CandidateId,
                        leaderboardArn: arn,
                        displayName: candidate.DisplayName,
                        labels: labelsOf(candidate.Labels),
                      },
                    ]
                  : [],
              ),
            ),
          ),
        read: Effect.fn(function* ({ olds, output }) {
          const leaderboardArn = output?.leaderboardArn ?? olds?.leaderboardArn;
          if (leaderboardArn === undefined) return undefined;
          const candidateId =
            output?.candidateId ??
            (olds?.candidateConfig !== undefined
              ? yield* findCandidateId(leaderboardArn, olds.candidateConfig)
              : undefined);
          if (candidateId === undefined) return undefined;
          const candidate = yield* getCandidateOrUndefined(leaderboardArn, candidateId);
          // Candidates carry no tags: a candidate is the one its configuration
          // names, so there is no foreign candidate to tell apart.
          return candidate ? toAttrs(leaderboardArn, candidateId, candidate) : undefined;
        }),
        diff: Effect.fn(function* ({ news, olds }) {
          if (!isResolved(news)) return;
          if (olds === undefined) return;
          // The leaderboard and the configuration are the candidate's
          // identity; everything else converges in place.
          if (
            olds.leaderboardArn !== news.leaderboardArn ||
            configKey(olds.candidateConfig) !== configKey(news.candidateConfig)
          ) {
            return { action: "replace" } as const;
          }
        }),
        reconcile: Effect.fn(function* ({ news, olds, output, session }) {
          if (!news) {
            return yield* new LeaderboardCandidateInvalidProps({
              message: "SageMaker LeaderboardCandidate requires props",
            });
          }
          if (news.evaluationResults.length === 0) {
            return yield* new LeaderboardCandidateInvalidProps({
              message: "evaluationResults needs at least one result",
            });
          }
          const leaderboardArn = news.leaderboardArn;
          const desiredResults = yield* toResults(news.evaluationResults);
          const desiredLabels = news.labels ?? {};

          // Observe — by cached ID first, then by configuration (lost state).
          let candidateId =
            output?.leaderboardArn === leaderboardArn
              ? output.candidateId
              : yield* findCandidateId(leaderboardArn, news.candidateConfig);
          let observed =
            candidateId !== undefined
              ? yield* getCandidateOrUndefined(leaderboardArn, candidateId)
              : undefined;

          if (observed !== undefined && candidateId !== undefined) {
            const observedKeys = new Set((observed.EvaluationResults ?? []).map(resultKey));
            const missing = [...desiredResults.keys()].filter((key) => !observedKeys.has(key));
            // Results this resource declared before and no longer does.
            const dropped = [...(yield* toResults(olds?.evaluationResults ?? [])).keys()].filter(
              (key) => !desiredResults.has(key) && observedKeys.has(key),
            );
            const labelsDiffer =
              JSON.stringify(sorted(labelsOf(observed.Labels))) !==
              JSON.stringify(sorted(desiredLabels));
            // SageMaker can't rename a candidate or remove one result, and it
            // only sets labels alongside a new result. Those converge by
            // deleting the candidate and adding it again, under the same ID.
            if (
              dropped.length > 0 ||
              (news.displayName !== undefined && observed.DisplayName !== news.displayName) ||
              (labelsDiffer && missing.length === 0)
            ) {
              yield* session.note(`Re-adding candidate ${candidateId}...`);
              yield* deleteCandidateIfExists(leaderboardArn, candidateId);
              observed = undefined;
            } else if (missing.length > 0) {
              // Sync — append only the results the candidate doesn't have.
              yield* sagemaker.addCandidate({
                LeaderboardArn: leaderboardArn,
                CandidateConfig: news.candidateConfig,
                Labels: desiredLabels,
                EvaluationResults: missing.map((key) => desiredResults.get(key)!),
              });
            }
          }

          // Ensure — add the candidate with every declared result.
          if (observed === undefined) {
            const added = yield* sagemaker.addCandidate({
              LeaderboardArn: leaderboardArn,
              DisplayName: news.displayName,
              Labels: desiredLabels,
              CandidateConfig: news.candidateConfig,
              EvaluationResults: [...desiredResults.values()],
            });
            candidateId = added.CandidateId;
          }
          if (candidateId === undefined) {
            return yield* new LeaderboardCandidateUnexpectedResponse({
              message: "AddCandidate returned no CandidateId",
            });
          }

          // The previous generation lived under another leaderboard or ID
          // (its identity changed without a replacement): remove it, or its
          // leaderboard can never be deleted.
          if (
            output !== undefined &&
            (output.leaderboardArn !== leaderboardArn || output.candidateId !== candidateId)
          ) {
            yield* deleteCandidateIfExists(output.leaderboardArn, output.candidateId);
          }

          const final = yield* getCandidateOrUndefined(leaderboardArn, candidateId);
          if (final === undefined) {
            return yield* new LeaderboardCandidateUnexpectedResponse({
              message: `failed to read candidate ${candidateId}`,
            });
          }
          yield* session.note(candidateId);
          return toAttrs(leaderboardArn, candidateId, final);
        }),
        delete: Effect.fn(function* ({ output }) {
          yield* deleteCandidateIfExists(output.leaderboardArn, output.candidateId);
        }),
      };
    }),
  );
