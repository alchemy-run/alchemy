import * as control from "@distilled.cloud/aws/bedrock-agentcore-control";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { createInternalTags, hasAlchemyTags } from "alchemy/Tags";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import {
  AgentCoreProvisioningFailed,
  createAgentCoreName,
  holds,
  readAgentCoreTags,
  redact,
  retryWhileConflict,
  retryWhileValidation,
  syncAgentCoreTags,
  unredact,
} from "./internal.ts";

export interface OnlineEvaluationConfigProps {
  /**
   * Name of the evaluation. If omitted, a deterministic physical name is
   * generated. Changing it replaces the evaluation.
   */
  onlineEvaluationConfigName?: string;
  /**
   * A description of the evaluation.
   */
  description?: string;
  /**
   * Which of the agent's sessions are judged, passed through to the
   * AgentCore API unchanged: the share to sample, and filters on them.
   */
  rule: control.Rule;
  /**
   * Where the agent's traces are read from: the CloudWatch log groups it
   * writes them to, and the service names it writes them under.
   */
  dataSourceConfig: control.DataSourceConfig;
  /**
   * The evaluators that judge each sampled session: a built-in one by its
   * id (`Builtin.Helpfulness`), or an `AWS.BedrockAgentCore.Evaluator`'s.
   */
  evaluators?: control.EvaluatorReference[];
  /**
   * The ARN of the role the service reads the traces and calls the
   * evaluators' models with. Must trust `bedrock-agentcore.amazonaws.com`.
   */
  evaluationExecutionRoleArn: string;
  /**
   * Whether the evaluation runs. A disabled one keeps its configuration and
   * judges nothing.
   * @default true
   */
  enabled?: boolean;
  /**
   * Tags to apply to the evaluation.
   */
  tags?: Record<string, string>;
}

export interface OnlineEvaluationConfig extends Resource<
  "AWS.BedrockAgentCore.OnlineEvaluationConfig",
  OnlineEvaluationConfigProps,
  {
    /**
     * The unique identifier of the evaluation.
     */
    onlineEvaluationConfigId: string;
    /**
     * The ARN of the evaluation.
     */
    onlineEvaluationConfigArn: string;
    /**
     * Name of the evaluation.
     */
    onlineEvaluationConfigName: string;
    /**
     * Current status of the evaluation (e.g. `ACTIVE`).
     */
    status: string;
    /**
     * Whether the evaluation is running (`ENABLED`) or not (`DISABLED`).
     */
    executionStatus: string;
  },
  never,
  undefined,
  OnlineEvaluationConfigLookup
> {}

/**
 * Props for {@link OnlineEvaluationConfig.lookup}: find an evaluation this
 * stack doesn't manage, in the ambient account and region.
 */
export interface OnlineEvaluationConfigLookup {
  /** The id of the existing evaluation. */
  onlineEvaluationConfigId: string;
}

/**
 * An online evaluation of Amazon Bedrock AgentCore: evaluators run on a
 * sample of an agent's live sessions, as they happen.
 *
 * The service reads the traces the agent writes to CloudWatch, judges the
 * sampled sessions with each evaluator, and writes the scores back to
 * CloudWatch.
 *
 * ### Judging live sessions
 * **Example:** A tenth of an agent's sessions, judged for helpfulness
 * ```typescript
 * import * as AWS from "@alchemy.run/aws";
 *
 * const live = yield* AWS.BedrockAgentCore.OnlineEvaluationConfig("Live", {
 *   rule: { samplingConfig: { samplingPercentage: 10 } },
 *   dataSourceConfig: {
 *     cloudWatchLogs: { logGroupNames: [logs.logGroupName], serviceNames: ["support-agent"] },
 *   },
 *   evaluators: [{ evaluatorId: "Builtin.Helpfulness" }],
 *   evaluationExecutionRoleArn: role.roleArn,
 * });
 * ```
 *
 * @resource
 */
export const OnlineEvaluationConfig = Resource<OnlineEvaluationConfig>(
  "AWS.BedrockAgentCore.OnlineEvaluationConfig",
);

/** Statuses indicating an in-flight transition to wait out. */
const TRANSIENT = new Set(["CREATING", "UPDATING", "DELETING"]);

export const OnlineEvaluationConfigProvider = () =>
  Provider.effect(
    OnlineEvaluationConfig,
    Effect.gen(function* () {
      const createName = Effect.fn(function* (
        id: string,
        props: Pick<OnlineEvaluationConfigProps, "onlineEvaluationConfigName">,
      ) {
        return props.onlineEvaluationConfigName ?? (yield* createAgentCoreName(id));
      });

      const getOrUndefined = Effect.fn(function* (onlineEvaluationConfigId: string) {
        return yield* control
          .getOnlineEvaluationConfig({ onlineEvaluationConfigId })
          .pipe(Effect.catchTag("ResourceNotFoundException", () => Effect.undefined));
      });

      const findByName = Effect.fn(function* (name: string) {
        const pages = yield* control.listOnlineEvaluationConfigs.pages({}).pipe(Stream.runCollect);
        const summary = Array.from(pages)
          .flatMap((page) => page.onlineEvaluationConfigs ?? [])
          .find((each) => each.onlineEvaluationConfigName === name && each.status !== "DELETING");
        return summary === undefined
          ? undefined
          : yield* getOrUndefined(summary.onlineEvaluationConfigId);
      });

      const waitForSettled = Effect.fn(function* (onlineEvaluationConfigId: string) {
        return yield* getOrUndefined(onlineEvaluationConfigId).pipe(
          Effect.repeat({
            schedule: Schedule.fixed("3 seconds"),
            until: (config) => config === undefined || !TRANSIENT.has(config.status),
            times: 40,
          }),
        );
      });

      const toAttributes = (config: control.GetOnlineEvaluationConfigResponse) => ({
        onlineEvaluationConfigId: config.onlineEvaluationConfigId,
        onlineEvaluationConfigArn: config.onlineEvaluationConfigArn,
        onlineEvaluationConfigName: config.onlineEvaluationConfigName,
        status: config.status as string,
        executionStatus: config.executionStatus as string,
      });

      return {
        stables: [
          "onlineEvaluationConfigId",
          "onlineEvaluationConfigArn",
          "onlineEvaluationConfigName",
        ],

        diff: Effect.fn(function* ({ id, olds, news, output }) {
          if (!isResolved(news)) return;
          const name = output?.onlineEvaluationConfigName ?? (yield* createName(id, olds));
          if (
            news.onlineEvaluationConfigName !== undefined &&
            news.onlineEvaluationConfigName !== name
          ) {
            return { action: "replace" } as const;
          }
        }),

        lookup: Effect.fn(function* ({ onlineEvaluationConfigId }) {
          const config = yield* getOrUndefined(onlineEvaluationConfigId);
          return config === undefined || config.status === "DELETING"
            ? undefined
            : toAttributes(config);
        }),

        read: Effect.fn(function* ({ id, olds, output }) {
          const config = output?.onlineEvaluationConfigId
            ? yield* getOrUndefined(output.onlineEvaluationConfigId)
            : yield* findByName(yield* createName(id, olds ?? {}));
          if (config === undefined || config.status === "DELETING") return undefined;
          const attrs = toAttributes(config);
          const tags = yield* readAgentCoreTags(config.onlineEvaluationConfigArn);
          return (yield* hasAlchemyTags(id, tags)) ? attrs : Unowned(attrs);
        }),

        reconcile: Effect.fn(function* ({ id, news: props, output, session }) {
          const name = output?.onlineEvaluationConfigName ?? (yield* createName(id, props));
          const desiredTags = { ...props.tags, ...(yield* createInternalTags(id)) };
          const executionStatus = props.enabled === false ? "DISABLED" : "ENABLED";

          // 1. OBSERVE
          let config = output?.onlineEvaluationConfigId
            ? yield* getOrUndefined(output.onlineEvaluationConfigId)
            : undefined;
          if (config === undefined) config = yield* findByName(name);

          // 2. ENSURE — a role made in the same deploy is not assumable at
          // once, and a name taken a moment ago is a race.
          if (config === undefined) {
            const created = yield* control
              .createOnlineEvaluationConfig({
                onlineEvaluationConfigName: name,
                description: redact(props.description),
                rule: props.rule,
                dataSourceConfig: props.dataSourceConfig,
                evaluators: props.evaluators,
                evaluationExecutionRoleArn: props.evaluationExecutionRoleArn,
                enableOnCreate: executionStatus === "ENABLED",
                tags: desiredTags,
              })
              .pipe(
                retryWhileValidation,
                retryWhileConflict,
                Effect.catchTag("ConflictException", () => Effect.undefined),
              );
            config =
              created === undefined
                ? yield* findByName(name)
                : yield* getOrUndefined(created.onlineEvaluationConfigId);
          }
          if (config === undefined) {
            return yield* new AgentCoreProvisioningFailed({
              message: `online evaluation '${name}' was neither created nor found`,
            });
          }
          config = (yield* waitForSettled(config.onlineEvaluationConfigId)) ?? config;

          // 3. SYNC — converge the mutable settings from OBSERVED state.
          const drifted =
            (unredact(config.description) ?? undefined) !== props.description ||
            !holds(config.rule, props.rule) ||
            !holds(config.dataSourceConfig, props.dataSourceConfig) ||
            (config.evaluators ?? []).length !== (props.evaluators ?? []).length ||
            !holds(config.evaluators ?? [], props.evaluators ?? []) ||
            config.evaluationExecutionRoleArn !== props.evaluationExecutionRoleArn ||
            config.executionStatus !== executionStatus;
          if (drifted && config.status !== "CREATE_FAILED") {
            yield* control
              .updateOnlineEvaluationConfig({
                onlineEvaluationConfigId: config.onlineEvaluationConfigId,
                description: redact(props.description),
                rule: props.rule,
                dataSourceConfig: props.dataSourceConfig,
                evaluators: props.evaluators ?? [],
                evaluationExecutionRoleArn: props.evaluationExecutionRoleArn,
                executionStatus,
              })
              .pipe(retryWhileConflict);
            config = (yield* waitForSettled(config.onlineEvaluationConfigId)) ?? config;
          }
          if (
            config.status === "CREATE_FAILED" ||
            config.status === "UPDATE_FAILED" ||
            config.status === "ERROR"
          ) {
            return yield* new AgentCoreProvisioningFailed({
              message: `online evaluation '${name}' is ${config.status}: ${config.failureReason ?? "unknown"}`,
            });
          }
          yield* syncAgentCoreTags(config.onlineEvaluationConfigArn, desiredTags);

          // 4. RETURN fresh attributes.
          yield* session.note(config.onlineEvaluationConfigId);
          return toAttributes(config);
        }),

        delete: Effect.fn(function* ({ output }) {
          yield* control
            .deleteOnlineEvaluationConfig({
              onlineEvaluationConfigId: output.onlineEvaluationConfigId,
            })
            .pipe(
              retryWhileConflict,
              Effect.catchTag("ResourceNotFoundException", () => Effect.undefined),
            );
          yield* getOrUndefined(output.onlineEvaluationConfigId).pipe(
            Effect.repeat({
              schedule: Schedule.fixed("3 seconds"),
              until: (config) => config === undefined,
              times: 40,
            }),
          );
        }),
      };
    }),
  );
