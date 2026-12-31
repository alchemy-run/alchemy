import * as control from "@distilled.cloud/aws/bedrock-agentcore-control";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { createInternalTags, hasAlchemyTags } from "alchemy/Tags";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { redactValues } from "../internal/RedactedTags.ts";
import {
  AgentCoreProvisioningFailed,
  holds,
  readAgentCoreTags,
  redact,
  retryWhileConflict,
  retryWhileValidation,
  syncAgentCoreTags,
  unredact,
} from "./internal.ts";

export interface HarnessProps {
  /**
   * Name of the harness. Must match `[a-zA-Z][a-zA-Z0-9_]{0,39}`
   * (underscores, no hyphens). If omitted, a deterministic physical name is
   * generated from the app, stage, and logical ID. Changing the name
   * triggers a replacement.
   */
  harnessName?: string;
  /**
   * The ARN of the IAM role the harness runs as. It must trust
   * `bedrock-agentcore.amazonaws.com`, and allow invoking the model and
   * reading and writing the harness's memory (the `bedrock-agentcore`
   * event and memory record actions on `memory/*`): every turn does both.
   */
  executionRoleArn: string;
  /**
   * The model the agent runs on, passed through to the AgentCore API
   * unchanged: `{ bedrockModelConfig: { modelId } }`, or one of
   * `openAiModelConfig`, `geminiModelConfig` and `liteLlmModelConfig`.
   * An invocation may name another.
   *
   * @default the service's current recommended model
   */
  model?: control.HarnessModelConfiguration;
  /**
   * What the agent is told to do.
   *
   * @default the service's own instructions
   */
  systemPrompt?: string;
  /**
   * The tools the agent may be given: a gateway (`agentcore_gateway`), a
   * remote MCP server (`remote_mcp`), the built-in browser or code
   * interpreter, or a function the caller runs (`inline_function`).
   */
  tools?: control.HarnessTool[];
  /**
   * Skills the agent can load: a path in the environment, an S3 object, a
   * Git repository, or one of the skills AWS curates.
   */
  skills?: control.HarnessSkill[];
  /**
   * Which tools the agent may call, by selector. Narrow a broad tool set
   * here, or on each invocation.
   */
  allowedTools?: string[];
  /**
   * The memory the agent keeps across sessions.
   *
   * @default memory the service manages
   */
  memory?: control.HarnessMemoryConfiguration;
  /**
   * What happens when a conversation outgrows the model's context window.
   */
  truncation?: control.HarnessTruncationConfiguration;
  /**
   * Lifecycle hooks: a Lambda Function that allows or denies an invocation
   * or a tool call, or an SNS topic or EventBridge bus that is told of one.
   */
  hooks?: control.HarnessHook[];
  /**
   * Where each session runs: its lifetime, its network, and the file
   * systems mounted in it.
   */
  environment?: control.HarnessEnvironmentProviderRequest;
  /**
   * Environment variables of each session.
   */
  environmentVariables?: Record<string, string>;
  /**
   * The most steps of the agent loop one invocation may take.
   */
  maxIterations?: number;
  /**
   * The most tokens one invocation may use, across its steps.
   */
  maxTokens?: number;
  /**
   * Seconds one invocation may run.
   */
  timeoutSeconds?: number;
  /**
   * Tags to apply to the harness. Merged with internal Alchemy tags.
   */
  tags?: Record<string, string>;
}

export interface Harness extends Resource<
  "AWS.BedrockAgentCore.Harness",
  HarnessProps,
  {
    /**
     * The unique identifier of the harness.
     */
    harnessId: string;
    /**
     * The ARN of the harness.
     */
    harnessArn: string;
    /**
     * Name of the harness.
     */
    harnessName: string;
    /**
     * The current version of the harness (a new one on every update).
     */
    harnessVersion: string | undefined;
    /**
     * Current status of the harness (e.g. `READY`).
     */
    status: string;
  },
  never,
  undefined,
  HarnessLookup
> {}

/**
 * Props for {@link Harness.lookup}: find a harness this stack doesn't
 * manage, in the ambient account and region.
 */
export interface HarnessLookup {
  /** The id of the existing harness. */
  harnessId: string;
}

/**
 * An Amazon Bedrock AgentCore harness: an agent declared as configuration.
 * You say which model, instructions, tools, skills and memory it has, and
 * the service runs the loop, each session in a microVM of its own with a
 * file system and a shell. There is no agent code and no container to
 * build.
 *
 * Invoke it with `AWS.BedrockAgentCore.InvokeHarness`. The loop is AWS's
 * own (Strands): to run an `AI.Process` with tools of your own, use
 * `AIAWS.ManagedAgentsHarness`, where the service calls your tools back.
 *
 * ### Declaring a harness
 * **Example:** A model and instructions
 * ```typescript
 * import * as AWS from "@alchemy.run/aws";
 *
 * const support = yield* AWS.BedrockAgentCore.Harness("Support", {
 *   executionRoleArn: role.roleArn,
 *   model: { bedrockModelConfig: { modelId: "us.anthropic.claude-sonnet-5-5" } },
 *   systemPrompt: "Answer billing questions. Never issue refunds.",
 * });
 * ```
 *
 * **Example:** With a gateway's tools, and limits
 * ```typescript
 * const support = yield* AWS.BedrockAgentCore.Harness("Support", {
 *   executionRoleArn: role.roleArn,
 *   model: { bedrockModelConfig: { modelId: "us.anthropic.claude-sonnet-5-5" } },
 *   tools: [
 *     {
 *       type: "agentcore_gateway",
 *       name: "tickets",
 *       config: { agentCoreGateway: { gatewayArn: gateway.gatewayArn } },
 *     },
 *   ],
 *   maxIterations: 20,
 *   timeoutSeconds: 300,
 * });
 * ```
 *
 * @resource
 */
export const Harness = Resource<Harness>("AWS.BedrockAgentCore.Harness");

/** Statuses indicating an in-flight transition to wait out. */
const HARNESS_TRANSIENT = new Set(["CREATING", "UPDATING", "DELETING"]);

export const HarnessProvider = () =>
  Provider.effect(
    Harness,
    Effect.gen(function* () {
      const createName = Effect.fn(function* (
        id: string,
        props: Pick<HarnessProps, "harnessName">,
      ) {
        if (props.harnessName !== undefined) return props.harnessName;
        // A harness name holds 40 characters, with underscores and no hyphens.
        const name = yield* createPhysicalName({ id, maxLength: 40, delimiter: "_" });
        return name.replaceAll("-", "_");
      });

      const getOrUndefined = Effect.fn(function* (harnessId: string) {
        return yield* control.getHarness({ harnessId }).pipe(
          Effect.map((found) => found.harness),
          Effect.catchTag("ResourceNotFoundException", () => Effect.undefined),
        );
      });

      const findByName = Effect.fn(function* (name: string) {
        const pages = yield* control.listHarnesses.pages({}).pipe(Stream.runCollect);
        const summary = Array.from(pages)
          .flatMap((page) => page.harnesses ?? [])
          .find((each) => each.harnessName === name);
        return summary === undefined ? undefined : yield* getOrUndefined(summary.harnessId);
      });

      const waitForSettled = Effect.fn(function* (harnessId: string) {
        return yield* getOrUndefined(harnessId).pipe(
          Effect.repeat({
            schedule: Schedule.fixed("5 seconds"),
            until: (harness) => harness === undefined || !HARNESS_TRANSIENT.has(harness.status),
            times: 60,
          }),
        );
      });

      const toAttributes = (harness: control.Harness) => ({
        harnessId: harness.harnessId,
        harnessArn: harness.arn,
        harnessName: harness.harnessName,
        harnessVersion: harness.harnessVersion,
        status: harness.status as string,
      });

      /** Delete a harness, and wait until it is gone. */
      const remove = Effect.fn(function* (harnessId: string) {
        // Look first: deleting a harness that is gone is refused as
        // AccessDeniedException, not as a missing resource.
        const found = yield* getOrUndefined(harnessId);
        if (found === undefined) return;
        if (found.status !== "DELETING") {
          yield* control.deleteHarness({ harnessId }).pipe(
            retryWhileConflict,
            Effect.catchTag("ResourceNotFoundException", () => Effect.undefined),
          );
        }
        yield* getOrUndefined(harnessId).pipe(
          Effect.repeat({
            schedule: Schedule.fixed("5 seconds"),
            until: (harness) => harness === undefined,
            // A harness takes its runtime and its memory with it: minutes.
            times: 72,
          }),
        );
      });

      /** What a create and an update are both given. */
      const settings = (props: HarnessProps) => ({
        executionRoleArn: props.executionRoleArn,
        model: props.model,
        systemPrompt:
          props.systemPrompt === undefined ? undefined : [{ text: redact(props.systemPrompt) }],
        tools: props.tools,
        skills: props.skills,
        allowedTools: props.allowedTools,
        truncation: props.truncation,
        hooks: props.hooks,
        environment: props.environment,
        environmentVariables:
          props.environmentVariables && redactValues(props.environmentVariables),
        maxIterations: props.maxIterations,
        maxTokens: props.maxTokens,
        timeoutSeconds: props.timeoutSeconds,
      });

      const differs = (desired: unknown, observed: unknown) => !holds(observed, desired);

      return {
        stables: ["harnessId", "harnessArn", "harnessName"],

        list: () =>
          Effect.gen(function* () {
            const pages = yield* control.listHarnesses.pages({}).pipe(Stream.runCollect);
            const summaries = Array.from(pages).flatMap((page) => page.harnesses ?? []);
            const hydrated = yield* Effect.forEach(
              summaries,
              (each) => getOrUndefined(each.harnessId),
              { concurrency: 5 },
            );
            return hydrated.filter((harness) => harness !== undefined).map(toAttributes);
          }),

        lookup: Effect.fn(function* ({ harnessId }) {
          const harness = yield* getOrUndefined(harnessId);
          if (harness === undefined || harness.status === "DELETING") return undefined;
          return toAttributes(harness);
        }),

        read: Effect.fn(function* ({ id, olds, output }) {
          const harness = output?.harnessId
            ? yield* getOrUndefined(output.harnessId)
            : yield* findByName(yield* createName(id, olds ?? ({} as HarnessProps)));
          if (harness === undefined || harness.status === "DELETING") return undefined;
          const attrs = toAttributes(harness);
          const tags = yield* readAgentCoreTags(harness.arn);
          return (yield* hasAlchemyTags(id, tags)) ? attrs : Unowned(attrs);
        }),

        diff: Effect.fn(function* ({ id, news, olds }) {
          if (!isResolved(news)) return undefined;
          const oldName = yield* createName(id, olds ?? ({} as HarnessProps));
          const newName = yield* createName(id, news ?? ({} as HarnessProps));
          if (oldName !== newName) return { action: "replace" } as const;
          // Everything else converges in place: each update is a new version.
        }),

        reconcile: Effect.fn(function* ({ id, news: props, output, session }) {
          const name = output?.harnessName ?? (yield* createName(id, props));
          const desiredTags = { ...props.tags, ...(yield* createInternalTags(id)) };

          // 1. OBSERVE
          const observed = output?.harnessId ? yield* getOrUndefined(output.harnessId) : undefined;

          // 2. ENSURE — a name taken a moment ago is a race. A role made a
          // moment ago is not yet assumable by the service, which accepts
          // the harness and then fails it: a harness that failed to be
          // created is removed and made again, a few times.
          const ensure = Effect.gen(function* () {
            let harness = observed ?? (yield* findByName(name));
            if (harness === undefined) {
              const created = yield* control
                .createHarness({
                  harnessName: name,
                  ...settings(props),
                  memory: props.memory,
                  tags: desiredTags,
                })
                .pipe(
                  retryWhileValidation,
                  Effect.catchTag("ConflictException", () => Effect.undefined),
                );
              harness =
                created === undefined
                  ? yield* findByName(name)
                  : yield* getOrUndefined(created.harness.harnessId);
            }
            if (harness === undefined) {
              return yield* new AgentCoreProvisioningFailed({
                message: `harness '${name}' was neither created nor found`,
              });
            }
            harness = (yield* waitForSettled(harness.harnessId)) ?? harness;
            if (harness.status === "CREATE_FAILED") {
              yield* remove(harness.harnessId);
              return yield* new AgentCoreProvisioningFailed({
                message: `harness '${name}' failed: ${harness.failureReason ?? "unknown"}`,
              });
            }
            return harness;
          });
          let harness = yield* ensure.pipe(
            Effect.retry({
              while: (error) => error._tag === "AgentCoreProvisioningFailed",
              schedule: Schedule.spaced("10 seconds"),
              times: 3,
            }),
          );

          // 3. SYNC — converge what was declared from OBSERVED state. What
          // was left out is the service's to choose, and is not compared.
          const desired = settings(props);
          const drifted =
            harness.executionRoleArn !== props.executionRoleArn ||
            differs(desired.model, harness.model) ||
            differs(
              props.systemPrompt,
              harness.systemPrompt.map((block) => unredact(block.text)).join(""),
            ) ||
            differs(desired.tools, harness.tools) ||
            differs(desired.skills, harness.skills) ||
            differs(desired.allowedTools, harness.allowedTools) ||
            differs(desired.truncation, harness.truncation) ||
            differs(desired.hooks, harness.hooks) ||
            differs(desired.environmentVariables, harness.environmentVariables) ||
            differs(desired.maxIterations, harness.maxIterations) ||
            differs(desired.maxTokens, harness.maxTokens) ||
            differs(desired.timeoutSeconds, harness.timeoutSeconds);
          if (drifted) {
            yield* control
              .updateHarness({ harnessId: harness.harnessId, ...desired })
              .pipe(retryWhileConflict);
            harness = (yield* waitForSettled(harness.harnessId)) ?? harness;
          }
          if (harness.status === "UPDATE_FAILED") {
            return yield* new AgentCoreProvisioningFailed({
              message: `harness '${name}' failed: ${harness.failureReason ?? "unknown"}`,
            });
          }

          // 3b. SYNC TAGS against observed cloud tags.
          yield* syncAgentCoreTags(harness.arn, desiredTags);

          // 4. RETURN fresh attributes.
          yield* session.note(harness.harnessId);
          return toAttributes(harness);
        }),

        delete: Effect.fn(function* ({ output }) {
          yield* remove(output.harnessId);
        }),
      };
    }),
  );
