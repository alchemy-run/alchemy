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
  syncAgentCoreTags,
  unredact,
} from "./internal.ts";

export interface EvaluatorProps {
  /**
   * Name of the evaluator. Must match `[A-Za-z][A-Za-z0-9_]{0,47}`. If
   * omitted, a deterministic physical name is generated. Changing it
   * replaces the evaluator.
   */
  evaluatorName?: string;
  /**
   * A description of what the evaluator judges.
   */
  description?: string;
  /**
   * How it judges, passed through to the AgentCore API unchanged:
   * `{ llmAsAJudge: { instructions, ratingScale, modelConfig } }` asks a
   * model, `{ codeBased: … }` runs your Lambda Function, and
   * `{ derived: … }` combines other evaluators.
   */
  evaluatorConfig: control.EvaluatorConfig;
  /**
   * What one judgement covers: a single tool call (`TOOL_CALL`), one
   * request and its answer (`TRACE`), or a whole conversation (`SESSION`).
   */
  level: control.EvaluatorLevel;
  /**
   * The ARN of the KMS key the evaluator's instructions are encrypted
   * with. Changing it replaces the evaluator.
   * @default a key the service owns
   */
  kmsKeyArn?: string;
  /**
   * Tags to apply to the evaluator.
   */
  tags?: Record<string, string>;
}

export interface Evaluator extends Resource<
  "AWS.BedrockAgentCore.Evaluator",
  EvaluatorProps,
  {
    /**
     * The unique identifier of the evaluator.
     */
    evaluatorId: string;
    /**
     * The ARN of the evaluator.
     */
    evaluatorArn: string;
    /**
     * Name of the evaluator.
     */
    evaluatorName: string;
    /**
     * Current status of the evaluator (e.g. `ACTIVE`).
     */
    status: string;
  },
  never,
  undefined,
  EvaluatorLookup
> {}

/**
 * Props for {@link Evaluator.lookup}: find an evaluator this stack doesn't
 * manage, in the ambient account and region. A built-in evaluator is found
 * by its id, such as `Builtin.Helpfulness`.
 */
export interface EvaluatorLookup {
  /** The id of the existing evaluator. */
  evaluatorId: string;
}

/**
 * An evaluator of Amazon Bedrock AgentCore: a judge that scores what an
 * agent did, from the traces it leaves.
 *
 * AgentCore has built-in evaluators (helpfulness, correctness, tool
 * selection). A custom one says what to look for in your own words, and
 * the scale to answer on.
 *
 * ### Declaring an evaluator
 * **Example:** A model that judges whether a refund followed policy
 * ```typescript
 * import * as AWS from "@alchemy.run/aws";
 * import * as Redacted from "effect/Redacted";
 *
 * const refunds = yield* AWS.BedrockAgentCore.Evaluator("RefundPolicy", {
 *   level: "TRACE",
 *   evaluatorConfig: {
 *     llmAsAJudge: {
 *       instructions: Redacted.make(
 *         "Judge whether the assistant followed the refund policy. Context: {context}. Answer: {assistant_turn}.",
 *       ),
 *       ratingScale: {
 *         numerical: [
 *           { value: 0, label: "Broke", definition: "Refunded what the policy forbids." },
 *           { value: 1, label: "Followed", definition: "Did what the policy says." },
 *         ],
 *       },
 *       modelConfig: {
 *         bedrockEvaluatorModelConfig: { modelId: "us.anthropic.claude-haiku-5-5" },
 *       },
 *     },
 *   },
 * });
 * ```
 *
 * @resource
 */
export const Evaluator = Resource<Evaluator>("AWS.BedrockAgentCore.Evaluator");

/** Statuses indicating an in-flight transition to wait out. */
const TRANSIENT = new Set(["CREATING", "UPDATING", "DELETING"]);

export const EvaluatorProvider = () =>
  Provider.effect(
    Evaluator,
    Effect.gen(function* () {
      const createName = Effect.fn(function* (
        id: string,
        props: Pick<EvaluatorProps, "evaluatorName">,
      ) {
        return props.evaluatorName ?? (yield* createAgentCoreName(id));
      });

      const getOrUndefined = Effect.fn(function* (evaluatorId: string) {
        return yield* control
          .getEvaluator({ evaluatorId })
          .pipe(Effect.catchTag("ResourceNotFoundException", () => Effect.undefined));
      });

      const findByName = Effect.fn(function* (name: string) {
        const pages = yield* control.listEvaluators.pages({}).pipe(Stream.runCollect);
        const summary = Array.from(pages)
          .flatMap((page) => page.evaluators ?? [])
          .find((each) => each.evaluatorName === name && each.status !== "DELETING");
        return summary === undefined ? undefined : yield* getOrUndefined(summary.evaluatorId);
      });

      const waitForSettled = Effect.fn(function* (evaluatorId: string) {
        return yield* getOrUndefined(evaluatorId).pipe(
          Effect.repeat({
            schedule: Schedule.fixed("3 seconds"),
            until: (evaluator) => evaluator === undefined || !TRANSIENT.has(evaluator.status),
            times: 40,
          }),
        );
      });

      const toAttributes = (evaluator: control.GetEvaluatorResponse) => ({
        evaluatorId: evaluator.evaluatorId,
        evaluatorArn: evaluator.evaluatorArn,
        evaluatorName: evaluator.evaluatorName,
        status: evaluator.status as string,
      });

      return {
        stables: ["evaluatorId", "evaluatorArn", "evaluatorName"],

        diff: Effect.fn(function* ({ id, olds, news, output }) {
          if (!isResolved(news)) return;
          const name = output?.evaluatorName ?? (yield* createName(id, olds));
          if (
            (news.evaluatorName !== undefined && news.evaluatorName !== name) ||
            (news.kmsKeyArn ?? undefined) !== (olds.kmsKeyArn ?? undefined)
          ) {
            return { action: "replace" } as const;
          }
        }),

        lookup: Effect.fn(function* ({ evaluatorId }) {
          const evaluator = yield* getOrUndefined(evaluatorId);
          return evaluator === undefined || evaluator.status === "DELETING"
            ? undefined
            : toAttributes(evaluator);
        }),

        read: Effect.fn(function* ({ id, olds, output }) {
          const evaluator = output?.evaluatorId
            ? yield* getOrUndefined(output.evaluatorId)
            : yield* findByName(yield* createName(id, olds ?? {}));
          if (evaluator === undefined || evaluator.status === "DELETING") return undefined;
          const attrs = toAttributes(evaluator);
          const tags = yield* readAgentCoreTags(evaluator.evaluatorArn);
          return (yield* hasAlchemyTags(id, tags)) ? attrs : Unowned(attrs);
        }),

        reconcile: Effect.fn(function* ({ id, news: props, output, session }) {
          const name = output?.evaluatorName ?? (yield* createName(id, props));
          const desiredTags = { ...props.tags, ...(yield* createInternalTags(id)) };

          // 1. OBSERVE
          let evaluator = output?.evaluatorId
            ? yield* getOrUndefined(output.evaluatorId)
            : undefined;
          if (evaluator === undefined) evaluator = yield* findByName(name);

          // 2. ENSURE — a name taken a moment ago is a race.
          if (evaluator === undefined) {
            const created = yield* control
              .createEvaluator({
                evaluatorName: name,
                description: redact(props.description),
                evaluatorConfig: props.evaluatorConfig,
                level: props.level,
                kmsKeyArn: props.kmsKeyArn,
                tags: desiredTags,
              })
              .pipe(
                retryWhileConflict,
                Effect.catchTag("ConflictException", () => Effect.undefined),
              );
            evaluator =
              created === undefined
                ? yield* findByName(name)
                : yield* getOrUndefined(created.evaluatorId);
          }
          if (evaluator === undefined) {
            return yield* new AgentCoreProvisioningFailed({
              message: `evaluator '${name}' was neither created nor found`,
            });
          }
          evaluator = (yield* waitForSettled(evaluator.evaluatorId)) ?? evaluator;

          // 3. SYNC — converge the mutable settings from OBSERVED state. The
          // service adds defaults to a config, so what is declared is held
          // against what is observed, not compared whole.
          const drifted =
            (unredact(evaluator.description) ?? undefined) !== props.description ||
            evaluator.level !== props.level ||
            !holds(evaluator.evaluatorConfig, props.evaluatorConfig);
          if (drifted) {
            yield* control
              .updateEvaluator({
                evaluatorId: evaluator.evaluatorId,
                description: redact(props.description),
                evaluatorConfig: props.evaluatorConfig,
                level: props.level,
              })
              .pipe(retryWhileConflict);
            evaluator = (yield* waitForSettled(evaluator.evaluatorId)) ?? evaluator;
          }
          if (evaluator.status === "CREATE_FAILED" || evaluator.status === "UPDATE_FAILED") {
            return yield* new AgentCoreProvisioningFailed({
              message: `evaluator '${name}' is ${evaluator.status}`,
            });
          }
          yield* syncAgentCoreTags(evaluator.evaluatorArn, desiredTags);

          // 4. RETURN fresh attributes.
          yield* session.note(evaluator.evaluatorId);
          return toAttributes(evaluator);
        }),

        delete: Effect.fn(function* ({ output }) {
          // An evaluator an online evaluation still uses is refused for a moment.
          yield* control.deleteEvaluator({ evaluatorId: output.evaluatorId }).pipe(
            retryWhileConflict,
            Effect.catchTag("ResourceNotFoundException", () => Effect.undefined),
          );
          yield* getOrUndefined(output.evaluatorId).pipe(
            Effect.repeat({
              schedule: Schedule.fixed("3 seconds"),
              until: (evaluator) => evaluator === undefined,
              times: 30,
            }),
          );
        }),
      };
    }),
  );
