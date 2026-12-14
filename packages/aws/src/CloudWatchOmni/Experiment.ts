import * as omni from "@distilled.cloud/aws/cloudwatchomni";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { createInternalTags, hasAlchemyTags } from "alchemy/Tags";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import type { Providers } from "../Providers.ts";
import { observedTags, syncTags } from "./common.ts";

export interface ExperimentProps {
  /**
   * Name of the experiment.
   * @default a generated physical name
   */
  experimentName?: string;
  /**
   * A human-readable description of the experiment.
   */
  description?: string;
  /**
   * What the experiment's runs are tested against: the service name and
   * environment the target reports telemetry as, and its definition (a
   * Bedrock AgentCore runtime, an HTTPS endpoint, or a custom target your
   * own code invokes). Changing the target replaces the experiment.
   */
  target: omni.ExperimentTarget;
  /**
   * The type of experiment. Changing the type replaces the experiment.
   * @default "DATASET"
   */
  experimentType?: omni.ExperimentType;
  /**
   * Configuration for a dataset experiment: the role runs execute as, the
   * log group run records are written to (its name must start with
   * `/aws/cloudwatch/experiments/`), and the log groups traces are read
   * from. It cannot be changed while a run is `RUNNING` or `STOPPING`.
   */
  dataset: omni.DatasetExperimentConfig;
  /**
   * Tags to apply to the experiment. Merged with internal Alchemy tags.
   */
  tags?: Record<string, string>;
}

export interface Experiment extends Resource<
  "AWS.CloudWatchOmni.Experiment",
  ExperimentProps,
  {
    /**
     * Service-generated ID of the experiment (`exp-…`).
     */
    experimentId: string;
    /**
     * ARN of the experiment.
     */
    experimentArn: string;
    /**
     * Name of the experiment.
     */
    experimentName: string;
  },
  never,
  Providers,
  ExperimentLookup
> {}

/**
 * Props for {@link Experiment.lookup}: find an experiment this stack doesn't
 * manage, in the ambient account and region.
 */
export interface ExperimentLookup {
  /** The ID of the existing experiment (`exp-…`). */
  experimentId: string;
}

/**
 * A CloudWatch Omni experiment: a target (an AI agent or service) and the
 * configuration its runs share. Each run tests a dataset against one version
 * of the target and scores the cases with evaluators.
 *
 * ### Creating Experiments
 * **Example:** An experiment whose runs your own code reports
 * ```typescript
 * import * as CloudWatchOmni from "@alchemy.run/aws/CloudWatchOmni";
 *
 * // results log groups must be under /aws/cloudwatch/experiments/
 * const results = yield* AWS.Logs.LogGroup("ExperimentResults", {
 *   logGroupName: "/aws/cloudwatch/experiments/support-agent",
 * });
 *
 * const { accountId, region } = yield* AWS.AWSEnvironment.current;
 *
 * // only CloudWatch, acting for this account's experiments, may assume it
 * const role = yield* AWS.IAM.Role("ExperimentRole", {
 *   assumeRolePolicyDocument: {
 *     Version: "2012-10-17",
 *     Statement: [
 *       {
 *         Effect: "Allow",
 *         Principal: { Service: "cloudwatch.amazonaws.com" },
 *         Action: ["sts:AssumeRole"],
 *         Condition: {
 *           StringEquals: { "aws:SourceAccount": accountId },
 *           ArnLike: { "aws:SourceArn": `arn:aws:cloudwatch:${region}:${accountId}:experiment/*` },
 *         },
 *       },
 *     ],
 *   },
 *   // CloudWatch checks, creates and writes the results log group as this role
 *   inlinePolicies: {
 *     results: {
 *       Version: "2012-10-17",
 *       Statement: [
 *         { Effect: "Allow", Action: ["logs:DescribeLogGroups"], Resource: ["*"] },
 *         {
 *           Effect: "Allow",
 *           Action: ["logs:CreateLogGroup", "logs:CreateLogStream", "logs:PutLogEvents"],
 *           Resource: [`arn:aws:logs:${region}:${accountId}:log-group:/aws/cloudwatch/experiments/*`],
 *         },
 *       ],
 *     },
 *   },
 * });
 *
 * const experiment = yield* CloudWatchOmni.Experiment("SupportAgent", {
 *   description: "Regression suite for the support agent",
 *   target: {
 *     serviceName: "support-agent",
 *     environment: "production",
 *     definition: { custom: {} },
 *   },
 *   dataset: {
 *     executionRoleArn: role.roleArn,
 *     resultsLogGroup: results.logGroupName,
 *   },
 * });
 * ```
 *
 * **Example:** An experiment against a Bedrock AgentCore runtime
 * ```typescript
 * const experiment = yield* CloudWatchOmni.Experiment("SupportAgent", {
 *   target: {
 *     serviceName: "support-agent",
 *     environment: "production",
 *     definition: { agentCoreRuntime: { runtimeArn: runtime.agentRuntimeArn } },
 *   },
 *   dataset: {
 *     executionRoleArn: role.roleArn,
 *     resultsLogGroup: results.logGroupName,
 *     collectTraceStats: true,
 *   },
 * });
 * ```
 *
 * ### Reporting a Run at Runtime
 * **Example:** Report scored cases from a Lambda function
 * ```typescript
 * // init — bind the operations to the experiment
 * const putResults = yield* CloudWatchOmni.PutExperimentRunResults(experiment);
 * const completeRun = yield* CloudWatchOmni.CompleteExperimentRun(experiment);
 *
 * // runtime — the experiment's ID is injected automatically
 * yield* putResults({
 *   runId: "nightly-2026-12-01",
 *   run: {
 *     producer: { kind: "CUSTOM", name: "nightly-suite" },
 *     dataset: { source: "OTHER", name: "golden-set" },
 *   },
 *   results: [
 *     {
 *       caseId: "refund-policy",
 *       executionStatus: "COMPLETED",
 *       // each turn names the trace your agent emitted for it
 *       turns: [{ traceId, input: "What is the refund window?", output: "30 days." }],
 *     },
 *   ],
 * });
 * const { run } = yield* completeRun({ runId: "nightly-2026-12-01" });
 * ```
 *
 * ### Looking up an existing experiment
 * `Experiment.lookup` references an experiment Alchemy doesn't manage
 * (created in the console or by another stack), found by `experimentId`. It
 * is read during plan/deploy and never created, updated or deleted.
 *
 * **Example:** Reference an existing experiment
 * ```typescript
 * const existing = AWS.CloudWatchOmni.Experiment.lookup({
 *   experimentId: "exp-01JABCDEFGHJKMNPQRSTVWXYZ0",
 * });
 * ```
 *
 * @resource
 */
export const Experiment = Resource<Experiment>("AWS.CloudWatchOmni.Experiment");

const text = (value: string | Redacted.Redacted<string> | undefined): string =>
  value === undefined ? "" : Redacted.isRedacted(value) ? Redacted.value(value) : value;

/** Whether every field `desired` sets has the same value in `observed`. */
const sameConfig = (
  desired: omni.DatasetExperimentConfig,
  observed: omni.DatasetExperimentConfig | undefined,
) =>
  observed !== undefined &&
  desired.executionRoleArn === observed.executionRoleArn &&
  desired.resultsLogGroup === observed.resultsLogGroup &&
  (desired.collectTraceStats === undefined ||
    desired.collectTraceStats === (observed.collectTraceStats ?? false)) &&
  (desired.traceLogGroups === undefined ||
    JSON.stringify(desired.traceLogGroups) === JSON.stringify(observed.traceLogGroups ?? []));

/**
 * A freshly created execution role is refused with a `ValidationException`
 * (`EXECUTION_ROLE_NOT_ASSUMABLE`) until IAM finishes propagating it, which
 * takes a few seconds. That one code is retried; every other validation
 * failure is a real one and fails at once.
 */
const roleNotAssumableRetry = {
  while: (e: { readonly _tag: string; readonly message?: string }) =>
    e._tag === "ValidationException" &&
    (e.message?.startsWith("EXECUTION_ROLE_NOT_ASSUMABLE") ?? false),
  schedule: Schedule.spaced("5 seconds"),
  times: 10,
} as const;

export const ExperimentProvider = () =>
  Provider.effect(
    Experiment,
    Effect.gen(function* () {
      const createExperimentName = Effect.fn(function* (
        id: string,
        props: Pick<ExperimentProps, "experimentName">,
      ) {
        return props.experimentName ?? (yield* createPhysicalName({ id, maxLength: 64 }));
      });

      const getExperiment = (experimentId: string) =>
        omni.getExperiment({ experimentId }).pipe(
          Effect.map((r) => r.experiment),
          Effect.catchTag("ResourceNotFoundException", () => Effect.undefined),
        );

      // An experiment's ID is generated by the service, so when no ID was
      // persisted (a create whose state write was lost) it is found by its
      // generated name.
      const findByName = (experimentName: string) =>
        omni.listExperiments.items({}).pipe(
          Stream.filter((summary) => summary.name === experimentName),
          Stream.runHead,
          Effect.map((found) => (found._tag === "Some" ? found.value.experimentId : undefined)),
        );

      const observe = Effect.fn(function* (
        experimentName: string,
        experimentId: string | undefined,
      ) {
        const id = experimentId ?? (yield* findByName(experimentName));
        return id === undefined ? undefined : yield* getExperiment(id);
      });

      const attributes = (experiment: omni.ExperimentDetails, fallbackName: string) => ({
        experimentId: experiment.experimentId,
        experimentArn: experiment.experimentArn,
        experimentName: experiment.name ?? fallbackName,
      });

      return Experiment.Provider.of({
        stables: ["experimentId", "experimentArn"],
        list: () =>
          omni.listExperiments.items({}).pipe(
            Stream.map((summary) => ({
              experimentId: summary.experimentId,
              experimentArn: summary.experimentArn,
              experimentName: summary.name ?? summary.experimentId,
            })),
            Stream.runCollect,
            Effect.map((items) => Array.from(items)),
          ),
        lookup: Effect.fn(function* ({ experimentId }) {
          const found = yield* getExperiment(experimentId);
          return found === undefined ? undefined : attributes(found, experimentId);
        }),
        read: Effect.fn(function* ({ id, olds, output }) {
          const experimentName =
            output?.experimentName ?? (yield* createExperimentName(id, olds ?? {}));
          const found = yield* observe(experimentName, output?.experimentId);
          if (found === undefined) return undefined;
          const attrs = attributes(found, experimentName);
          const tags = yield* observedTags(found.experimentArn);
          return (yield* hasAlchemyTags(id, tags)) ? attrs : Unowned(attrs);
        }),
        diff: Effect.fn(function* ({ news, olds }) {
          if (!isResolved(news) || olds === undefined) return undefined;
          // The target and type are fixed when the experiment is created.
          if (
            JSON.stringify(olds.target) !== JSON.stringify(news.target) ||
            (olds.experimentType ?? "DATASET") !== (news.experimentType ?? "DATASET")
          ) {
            return { action: "replace" } as const;
          }
          // fall through: engine default update logic for mutable fields
        }),
        reconcile: Effect.fn(function* ({ id, news, output, session }) {
          const experimentName =
            news.experimentName ??
            output?.experimentName ??
            (yield* createExperimentName(id, news));
          const internalTags = yield* createInternalTags(id);
          const desiredTags = { ...news.tags, ...internalTags };

          // 1. OBSERVE — `output` only caches the ID; the experiment may be gone.
          let live = yield* observe(experimentName, output?.experimentId);

          if (live === undefined) {
            // 2. ENSURE — the client token makes a retried create return the
            //    same experiment instead of a second one.
            live = yield* omni
              .createExperiment({
                clientToken: experimentName,
                name: experimentName,
                description: news.description,
                target: news.target,
                experimentType: news.experimentType ?? "DATASET",
                experimentConfig: { dataset: news.dataset },
                tags: desiredTags,
              })
              .pipe(
                Effect.retry(roleNotAssumableRetry),
                Effect.map((r) => r.experiment),
              );
          }

          // 3. SYNC — name, description and configuration, each against
          //    observed state. UpdateExperiment changes only what it is given.
          const nameChanged = live.name !== experimentName;
          const descriptionChanged = text(live.description) !== (news.description ?? "");
          const configChanged = !sameConfig(news.dataset, live.experimentConfig.dataset);
          if (nameChanged || descriptionChanged || configChanged) {
            live = yield* omni
              .updateExperiment({
                experimentId: live.experimentId,
                name: nameChanged ? experimentName : undefined,
                description: descriptionChanged ? (news.description ?? "") : undefined,
                experimentConfig: configChanged ? { dataset: news.dataset } : undefined,
              })
              .pipe(
                Effect.retry(roleNotAssumableRetry),
                Effect.map((r) => r.experiment),
              );
          }

          // 3b. SYNC TAGS — against observed cloud tags, so adoption converges.
          yield* syncTags(live.experimentArn, desiredTags);

          yield* session.note(live.experimentId);
          return attributes(live, experimentName);
        }),
        delete: Effect.fn(function* ({ output }) {
          // Deleting an experiment that is already gone succeeds. A large
          // experiment answers ConflictException (DELETE_IN_PROGRESS) until
          // repeated calls finish the delete.
          yield* omni.deleteExperiment({ experimentId: output.experimentId }).pipe(
            Effect.retry({
              while: (e) => e._tag === "ConflictException",
              schedule: Schedule.spaced("3 seconds"),
              times: 10,
            }),
          );
        }),
      });
    }),
  );
