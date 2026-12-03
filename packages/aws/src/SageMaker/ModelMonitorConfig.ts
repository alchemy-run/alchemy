import * as sagemaker from "@distilled.cloud/aws/sagemaker";
import * as preview from "@distilled.cloud/aws/unstable/sagemaker";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { createInternalTags, diffTags, hasAlchemyTags, type Tags } from "alchemy/Tags";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as EffectStream from "effect/Stream";
import type { Providers } from "../Providers.ts";

export class ModelMonitorConfigInvalidProps extends Data.TaggedError(
  "ModelMonitorConfigInvalidProps",
)<{
  readonly message: string;
  readonly cause?: unknown;
}> {}

export class ModelMonitorConfigUnexpectedResponse extends Data.TaggedError(
  "ModelMonitorConfigUnexpectedResponse",
)<{
  readonly message: string;
  readonly cause?: unknown;
}> {}

/**
 * The model monitor configuration reached a terminal failed status.
 */
export class ModelMonitorConfigFailed extends Data.TaggedError("ModelMonitorConfigFailed")<{
  readonly configName: string;
  readonly status: string;
  readonly message: string | undefined;
}> {}

/**
 * The configuration is still transitioning toward the awaited state —
 * retried by the bounded wait schedule.
 */
class ModelMonitorConfigNotReady extends Data.TaggedError("ModelMonitorConfigNotReady")<{
  readonly configName: string;
  readonly status: string | undefined;
}> {}

export type ModelMonitorConfigStatus = preview.ModelMonitorConfigStatus;

/**
 * What a model monitor configuration monitors: exactly one of a SageMaker
 * endpoint or an Amazon Bedrock model.
 */
export type ModelMonitoringSource =
  | {
      /** A SageMaker endpoint to monitor. */
      SageMakerEndpoint: {
        /** Name of the endpoint. It must exist. */
        EndpointName: string;
        /** Name of the production variant on the endpoint. */
        VariantName?: string;
      };
      BedrockModel?: undefined;
    }
  | {
      SageMakerEndpoint?: undefined;
      /**
       * An Amazon Bedrock model to monitor. Bedrock model invocation
       * logging to CloudWatch Logs must be on in the account and region
       * (`AWS.Bedrock.ModelInvocationLogging`).
       */
      BedrockModel: {
        /** ID of the Bedrock model. */
        ModelId: string;
        /**
         * Limits monitoring to invocations that carry these Bedrock request
         * metadata entries. Up to 16.
         */
        RequestMetadata?: Record<string, string>;
      };
    };

/**
 * One evaluation criteria and how many traces its evaluators sample.
 */
export interface ModelMonitorEvalCriteria {
  /**
   * ARN of the evaluation criteria, such as an
   * `AWS.SageMaker.EvaluationCriteria`'s `evaluationCriteriaArn`. It can end
   * with a `major.minor.patch` version.
   */
  EvalCriteriaArn: string;
  /**
   * Version of the evaluation criteria, as `major.minor.patch`.
   */
  EvalCriteriaVersion?: string;
  /**
   * How many traces every evaluator under the criteria samples.
   */
  Sampling: {
    /** Percentage of traces to sample, from 0.01 to 100. */
    SamplingPercentage: number;
    /** Maximum number of records to sample, from 1 to 5000. */
    MaxRecords?: number;
  };
}

export interface ModelMonitorConfigProps {
  /**
   * Name of the configuration. Starts with a letter; up to 128 letters,
   * numbers, hyphens and underscores. Changing it replaces the
   * configuration.
   * @default ${app}-${stage}-${id}
   */
  name?: string;
  /**
   * The SageMaker endpoint or Bedrock model to monitor. Changing it replaces
   * the configuration.
   */
  monitoringSource: ModelMonitoringSource;
  /**
   * The evaluation criteria the monitor scores sampled traces with.
   */
  evalCriteria: ModelMonitorEvalCriteria;
  /**
   * The schedule the monitor runs on, such as `rate(1 day)`.
   */
  scheduleExpression: string;
  /**
   * ARN of the IAM role the monitor runs as.
   */
  roleArn: string;
  /**
   * Whether the monitor runs on its schedule. `false` pauses it: the
   * schedule is kept but nothing runs.
   * @default true
   */
  enabled?: boolean;
  /**
   * Tags to associate with the configuration. Merged with internal Alchemy
   * tags.
   */
  tags?: Record<string, string>;
}

export interface ModelMonitorConfig extends Resource<
  "AWS.SageMaker.ModelMonitorConfig",
  ModelMonitorConfigProps,
  {
    /**
     * ARN of the model monitor configuration.
     */
    modelMonitorConfigArn: string;
    /**
     * Name of the model monitor configuration.
     */
    modelMonitorConfigName: string;
    /**
     * `Active` when the monitor runs on its schedule, `Inactive` when it is
     * paused.
     */
    status: ModelMonitorConfigStatus;
    /**
     * The configuration's version, incremented on every update.
     */
    version: number | undefined;
  },
  never,
  Providers,
  ModelMonitorConfigLookup
> {}

/**
 * Props for {@link ModelMonitorConfig.lookup}: find a model monitor
 * configuration this stack doesn't manage, in the ambient account and region.
 */
export interface ModelMonitorConfigLookup {
  /** The name of the existing model monitor configuration. */
  name: string;
}

/**
 * A SageMaker model monitor configuration: a schedule that samples the
 * traces of a SageMaker endpoint or an Amazon Bedrock model and scores them
 * against evaluation criteria.
 *
 * Model monitor configurations are in public preview. AWS may change the API
 * and does not recommend it for production.
 *
 * ### Monitoring a SageMaker Endpoint
 * **Example:** Daily Evaluation of an Endpoint
 * ```typescript
 * import * as AWS from "@alchemy.run/aws";
 *
 * const monitor = yield* AWS.SageMaker.ModelMonitorConfig("SupportQuality", {
 *   monitoringSource: {
 *     SageMakerEndpoint: { EndpointName: endpoint.endpointName },
 *   },
 *   evalCriteria: {
 *     EvalCriteriaArn: criteriaArn,
 *     Sampling: { SamplingPercentage: 10, MaxRecords: 500 },
 *   },
 *   scheduleExpression: "rate(1 day)",
 *   roleArn: role.roleArn,
 * });
 * ```
 *
 * ### Monitoring a Bedrock Model
 * The monitor reads Bedrock's invocation logs, so turn on
 * `AWS.Bedrock.ModelInvocationLogging` to CloudWatch Logs first, and store the
 * criteria it scores with as `AWS.SageMaker.EvaluationCriteria`.
 *
 * **Example:** Logging and Criteria for a Monitor
 * ```typescript
 * yield* AWS.Bedrock.ModelInvocationLogging("Logging", {
 *   cloudWatchConfig: {
 *     logGroupName: logGroup.logGroupName,
 *     roleArn: loggingRole.roleArn,
 *   },
 * });
 *
 * const hub = yield* AWS.SageMaker.Hub("Evals", {});
 * const criteria = yield* AWS.SageMaker.EvaluationCriteria("Correctness", {
 *   hubName: hub.hubName,
 *   document: {
 *     CustomBenchmark: { Scorers: [{ BuiltInEvaluator: "Builtin.Correctness" }] },
 *   },
 * });
 * const criteriaArn = criteria.evaluationCriteriaArn;
 * ```
 *
 * **Example:** Monitor Tagged Invocations of a Bedrock Model
 * ```typescript
 * const monitor = yield* AWS.SageMaker.ModelMonitorConfig("NovaQuality", {
 *   monitoringSource: {
 *     BedrockModel: {
 *       ModelId: "amazon.nova-lite-v1:0",
 *       RequestMetadata: { app: "support-bot" },
 *     },
 *   },
 *   evalCriteria: {
 *     EvalCriteriaArn: criteriaArn,
 *     Sampling: { SamplingPercentage: 5 },
 *   },
 *   scheduleExpression: "rate(1 day)",
 *   roleArn: role.roleArn,
 * });
 * ```
 *
 * ### Pausing a Monitor
 * **Example:** Keep the Schedule, Stop the Runs
 * ```typescript
 * const monitor = yield* AWS.SageMaker.ModelMonitorConfig("SupportQuality", {
 *   monitoringSource: {
 *     SageMakerEndpoint: { EndpointName: endpoint.endpointName },
 *   },
 *   evalCriteria: {
 *     EvalCriteriaArn: criteriaArn,
 *     Sampling: { SamplingPercentage: 10 },
 *   },
 *   scheduleExpression: "rate(1 day)",
 *   roleArn: role.roleArn,
 *   enabled: false,
 * });
 * ```
 *
 * ### Looking up an existing model monitor configuration
 * `ModelMonitorConfig.lookup` references a configuration Alchemy doesn't
 * manage (created in the console or by another stack), found by `name`. It
 * is read during plan/deploy and never created, updated or deleted.
 *
 * **Example:** Reference an existing configuration
 * ```typescript
 * const existing = AWS.SageMaker.ModelMonitorConfig.lookup({ name: "my-monitor" });
 * ```
 *
 * @resource
 */
export const ModelMonitorConfig = Resource<ModelMonitorConfig>("AWS.SageMaker.ModelMonitorConfig");

const createMonitorName = (id: string, props: { name?: string | undefined }) =>
  props.name ? Effect.succeed(props.name) : createPhysicalName({ id, maxLength: 128 });

const getMonitorOrUndefined = (nameOrArn: string) =>
  preview
    .getModelMonitorConfig({ ModelMonitorConfigNameOrArn: nameOrArn })
    .pipe(Effect.catchTag("ResourceNotFound", () => Effect.undefined));

const toAttrs = (
  described: preview.GetModelMonitorConfigResponse,
): ModelMonitorConfig["Attributes"] => ({
  modelMonitorConfigArn: described.ModelMonitorConfigArn,
  modelMonitorConfigName: described.ModelMonitorConfigName,
  status: described.Status,
  version: described.Version,
});

const fetchMonitorTags = Effect.fn(function* (arn: string) {
  const tags = yield* sagemaker.listTags.items({ ResourceArn: arn }).pipe(
    EffectStream.runCollect,
    Effect.map((chunk) => Array.from(chunk)),
  );
  return Object.fromEntries(
    tags.flatMap((tag) => (tag.Key !== undefined ? [[tag.Key, tag.Value ?? ""]] : [])),
  );
});

/** The first (during the preview, only) evaluation criteria of a config. */
const criteriaOf = (config: preview.EvaluationConfig | undefined) =>
  config?.EvalCriteria ?? config?.EvalCriteriaList?.[0];

/**
 * Whether the observed criteria already match the desired ones. The version
 * is only compared when it is declared: SageMaker may fill it in.
 */
const criteriaMatch = (
  observed: preview.EvalCriteriaConfig | undefined,
  desired: ModelMonitorEvalCriteria,
) =>
  observed?.EvalCriteriaArn === desired.EvalCriteriaArn &&
  (desired.EvalCriteriaVersion === undefined ||
    observed.EvalCriteriaVersion === desired.EvalCriteriaVersion) &&
  observed.Sampling?.SamplingPercentage === desired.Sampling.SamplingPercentage &&
  observed.Sampling?.MaxRecords === desired.Sampling.MaxRecords;

// Explicitly-typed retry wrapper — an inline `Effect.retry` in provider
// lifecycle code leaks `Retry.Return`'s conditional type into declaration
// emit and widens the provider layer to `unknown` for every consumer of
// `AWS.providers()`.
const retryWhileNotReady = <A, E extends { readonly _tag: string }, R>(
  self: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> =>
  Effect.retry(self, {
    while: (e) => e._tag === "ModelMonitorConfigNotReady",
    schedule: Schedule.max([Schedule.spaced("3 seconds"), Schedule.recurs(20)]),
  });

/** Wait until the configuration settles in `Active` or `Inactive`. */
const waitForSettled = (name: string) =>
  retryWhileNotReady(
    Effect.gen(function* () {
      const described = yield* getMonitorOrUndefined(name);
      if (described?.Status === "Active" || described?.Status === "Inactive") {
        return described;
      }
      if (described?.Status === "Failed" || described?.Status === "DeleteFailed") {
        return yield* new ModelMonitorConfigFailed({
          configName: name,
          status: described.Status,
          message: described.StatusReason,
        });
      }
      return yield* new ModelMonitorConfigNotReady({ configName: name, status: described?.Status });
    }),
  );

/** Wait until an asynchronous delete has removed the configuration. */
const waitForGone = (name: string) =>
  retryWhileNotReady(
    Effect.gen(function* () {
      const described = yield* getMonitorOrUndefined(name);
      if (described === undefined) return;
      if (described.Status === "DeleteFailed") {
        return yield* new ModelMonitorConfigFailed({
          configName: name,
          status: described.Status,
          message: described.StatusReason,
        });
      }
      return yield* new ModelMonitorConfigNotReady({ configName: name, status: described.Status });
    }),
  );

export const ModelMonitorConfigProvider = () =>
  Provider.effect(
    ModelMonitorConfig,
    Effect.gen(function* () {
      return {
        // No `list`: ListModelMonitorConfigs only lists the configurations
        // of one named endpoint or Bedrock model, never the account's.
        stables: ["modelMonitorConfigArn", "modelMonitorConfigName"],
        lookup: Effect.fn(function* ({ name }) {
          const described = yield* getMonitorOrUndefined(name);
          if (!described || described.Status === "Deleting") return undefined;
          return toAttrs(described);
        }),
        read: Effect.fn(function* ({ id, olds, output }) {
          const name = output?.modelMonitorConfigName ?? (yield* createMonitorName(id, olds ?? {}));
          const described = yield* getMonitorOrUndefined(name);
          if (!described || described.Status === "Deleting") return undefined;
          const attrs = toAttrs(described);
          const tags = yield* fetchMonitorTags(attrs.modelMonitorConfigArn);
          return (yield* hasAlchemyTags(id, tags as Tags)) ? attrs : Unowned(attrs);
        }),
        diff: Effect.fn(function* ({ id, news, olds, output }) {
          if (!isResolved(news)) return;
          if (olds === undefined) return;
          // The name and the monitored source are fixed at creation. The
          // name is compared against the deployed one so a change in the
          // name generator never replaces a configuration.
          const oldName = output?.modelMonitorConfigName ?? (yield* createMonitorName(id, olds));
          const newName = news.name ?? oldName;
          if (
            oldName !== newName ||
            JSON.stringify(olds.monitoringSource) !== JSON.stringify(news.monitoringSource)
          ) {
            return { action: "replace" } as const;
          }
        }),
        reconcile: Effect.fn(function* ({ id, news, output, session }) {
          if (!news) {
            return yield* new ModelMonitorConfigInvalidProps({
              message: "SageMaker ModelMonitorConfig requires props",
            });
          }
          const name = output?.modelMonitorConfigName ?? (yield* createMonitorName(id, news));
          const internalTags = yield* createInternalTags(id);
          const desiredTags = { ...internalTags, ...news.tags };
          const enabled = news.enabled ?? true;

          // Observe — cloud state is authoritative.
          let described = yield* getMonitorOrUndefined(name);

          // Ensure — create if missing. A ConflictException means a
          // concurrent create won the race; the wait below observes it.
          if (described === undefined) {
            yield* preview
              .createModelMonitorConfig({
                ModelMonitorConfigName: name,
                MonitoringSource: news.monitoringSource,
                EvaluationConfig: { EvalCriteria: news.evalCriteria },
                ScheduleConfig: { ScheduleExpression: news.scheduleExpression },
                RoleArn: news.roleArn,
                Tags: Object.entries(desiredTags).map(([Key, Value]) => ({ Key, Value })),
              })
              .pipe(Effect.catchTag("ConflictException", () => Effect.void));
            yield* session.note(`Creating model monitor config ${name}...`);
          }
          // Wait out any in-flight transition before diffing.
          described = yield* waitForSettled(name);

          // Sync — diff observed settings against desired; send only the
          // settings that differ, since omitted ones keep their value.
          const criteriaChanged = !criteriaMatch(
            criteriaOf(described.EvaluationConfig),
            news.evalCriteria,
          );
          const scheduleChanged =
            described.ScheduleConfig.ScheduleExpression !== news.scheduleExpression;
          const roleChanged = described.RoleArn !== news.roleArn;
          const enabledChanged = (described.Status === "Active") !== enabled;
          if (criteriaChanged || scheduleChanged || roleChanged || enabledChanged) {
            yield* preview.updateModelMonitorConfig({
              ModelMonitorConfigNameOrArn: name,
              EvaluationConfig: criteriaChanged ? { EvalCriteria: news.evalCriteria } : undefined,
              ScheduleConfig: scheduleChanged
                ? { ScheduleExpression: news.scheduleExpression }
                : undefined,
              RoleArn: roleChanged ? news.roleArn : undefined,
              Enabled: enabledChanged ? enabled : undefined,
            });
            yield* session.note(`Updating model monitor config ${name}...`);
            described = yield* waitForSettled(name);
          }
          const attrs = toAttrs(described);

          // Sync tags — diff against OBSERVED cloud tags.
          const currentTags = yield* fetchMonitorTags(attrs.modelMonitorConfigArn);
          const { removed, upsert } = diffTags(currentTags, desiredTags);
          if (removed.length > 0) {
            yield* sagemaker.deleteTags({
              ResourceArn: attrs.modelMonitorConfigArn,
              TagKeys: removed,
            });
          }
          if (upsert.length > 0) {
            yield* sagemaker.addTags({
              ResourceArn: attrs.modelMonitorConfigArn,
              Tags: upsert.map(({ Key, Value }) => ({ Key, Value })),
            });
          }

          yield* session.note(attrs.modelMonitorConfigArn);
          return attrs;
        }),
        delete: Effect.fn(function* ({ output }) {
          // Deletion is asynchronous: the status turns `Deleting` and the
          // configuration disappears when it completes.
          yield* (
            preview
              .deleteModelMonitorConfig({
                ModelMonitorConfigNameOrArn: output.modelMonitorConfigName,
              })
              // ConflictException: a delete is already in flight.
              .pipe(Effect.catchTag(["ResourceNotFound", "ConflictException"], () => Effect.void))
          );
          yield* waitForGone(output.modelMonitorConfigName);
        }),
      };
    }),
  );
