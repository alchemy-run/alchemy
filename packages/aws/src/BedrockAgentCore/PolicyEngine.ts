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
  readAgentCoreTags,
  redact,
  retryWhileConflict,
  syncAgentCoreTags,
  unredact,
} from "./internal.ts";

export interface PolicyEngineProps {
  /**
   * Name of the policy engine. Must match `[A-Za-z][A-Za-z0-9_]{0,47}`. If
   * omitted, a deterministic physical name is generated. Changing it
   * replaces the engine.
   */
  name?: string;
  /**
   * A description of the policy engine.
   */
  description?: string;
  /**
   * The ARN of the KMS key the engine's policies are encrypted with.
   * Changing it replaces the engine.
   * @default a key the service owns
   */
  encryptionKeyArn?: string;
  /**
   * Tags to apply to the policy engine.
   */
  tags?: Record<string, string>;
}

export interface PolicyEngine extends Resource<
  "AWS.BedrockAgentCore.PolicyEngine",
  PolicyEngineProps,
  {
    /**
     * The unique identifier of the policy engine.
     */
    policyEngineId: string;
    /**
     * The ARN of the policy engine, which a gateway's
     * `policyEngineConfiguration.arn` takes.
     */
    policyEngineArn: string;
    /**
     * Name of the policy engine.
     */
    name: string;
    /**
     * Current status of the policy engine (e.g. `ACTIVE`).
     */
    status: string;
  },
  never,
  undefined,
  PolicyEngineLookup
> {}

/**
 * Props for {@link PolicyEngine.lookup}: find a policy engine this stack
 * doesn't manage, in the ambient account and region.
 */
export interface PolicyEngineLookup {
  /** The id of the existing policy engine. */
  policyEngineId: string;
}

/**
 * A policy engine of Amazon Bedrock AgentCore: the set of Cedar policies a
 * gateway checks every tool call against.
 *
 * The check happens in the gateway, outside the agent: a model cannot talk
 * its way past it. An engine attached to a gateway in `ENFORCE` mode
 * refuses every call no policy permits, so give it a policy that permits
 * what the agent may do before attaching it.
 *
 * ### Declaring an engine
 * **Example:** An engine and the gateway that enforces it
 * ```typescript
 * import * as AWS from "@alchemy.run/aws";
 *
 * const rules = yield* AWS.BedrockAgentCore.PolicyEngine("Rules");
 *
 * const gateway = yield* AWS.BedrockAgentCore.Gateway("Tools", {
 *   roleArn: role.roleArn,
 *   policyEngineConfiguration: { arn: rules.policyEngineArn, mode: "ENFORCE" },
 * });
 * ```
 *
 * @resource
 */
export const PolicyEngine = Resource<PolicyEngine>("AWS.BedrockAgentCore.PolicyEngine");

/** Statuses indicating an in-flight transition to wait out. */
const TRANSIENT = new Set(["CREATING", "UPDATING", "DELETING"]);

export const PolicyEngineProvider = () =>
  Provider.effect(
    PolicyEngine,
    Effect.gen(function* () {
      const createName = Effect.fn(function* (id: string, props: Pick<PolicyEngineProps, "name">) {
        return props.name ?? (yield* createAgentCoreName(id));
      });

      const getOrUndefined = Effect.fn(function* (policyEngineId: string) {
        return yield* control
          .getPolicyEngine({ policyEngineId })
          .pipe(Effect.catchTag("ResourceNotFoundException", () => Effect.undefined));
      });

      const findByName = Effect.fn(function* (name: string) {
        const pages = yield* control.listPolicyEngines.pages({}).pipe(Stream.runCollect);
        const summary = Array.from(pages)
          .flatMap((page) => page.policyEngines ?? [])
          .find((each) => each.name === name && each.status !== "DELETING");
        return summary === undefined ? undefined : yield* getOrUndefined(summary.policyEngineId);
      });

      const waitForSettled = Effect.fn(function* (policyEngineId: string) {
        return yield* getOrUndefined(policyEngineId).pipe(
          Effect.repeat({
            schedule: Schedule.fixed("3 seconds"),
            until: (engine) => engine === undefined || !TRANSIENT.has(engine.status),
            times: 40,
          }),
        );
      });

      const toAttributes = (engine: control.GetPolicyEngineResponse) => ({
        policyEngineId: engine.policyEngineId,
        policyEngineArn: engine.policyEngineArn,
        name: engine.name,
        status: engine.status as string,
      });

      return {
        stables: ["policyEngineId", "policyEngineArn", "name"],

        list: () =>
          control.listPolicyEngines.pages({}).pipe(
            Stream.runCollect,
            Effect.map((pages) =>
              Array.from(pages)
                .flatMap((page) => page.policyEngines ?? [])
                .filter((each) => each.status !== "DELETING")
                .map(toAttributes),
            ),
          ),

        diff: Effect.fn(function* ({ id, olds, news, output }) {
          if (!isResolved(news)) return;
          const name = output?.name ?? (yield* createName(id, olds));
          if (
            (news.name !== undefined && news.name !== name) ||
            (news.encryptionKeyArn ?? undefined) !== (olds.encryptionKeyArn ?? undefined)
          ) {
            return { action: "replace" } as const;
          }
        }),

        lookup: Effect.fn(function* ({ policyEngineId }) {
          const engine = yield* getOrUndefined(policyEngineId);
          return engine === undefined || engine.status === "DELETING"
            ? undefined
            : toAttributes(engine);
        }),

        read: Effect.fn(function* ({ id, olds, output }) {
          const engine = output?.policyEngineId
            ? yield* getOrUndefined(output.policyEngineId)
            : yield* findByName(yield* createName(id, olds ?? {}));
          if (engine === undefined || engine.status === "DELETING") return undefined;
          const attrs = toAttributes(engine);
          const tags = yield* readAgentCoreTags(engine.policyEngineArn);
          return (yield* hasAlchemyTags(id, tags)) ? attrs : Unowned(attrs);
        }),

        reconcile: Effect.fn(function* ({ id, news: props, output, session }) {
          const name = output?.name ?? (yield* createName(id, props));
          const desiredTags = { ...props.tags, ...(yield* createInternalTags(id)) };

          // 1. OBSERVE
          let engine = output?.policyEngineId
            ? yield* getOrUndefined(output.policyEngineId)
            : undefined;
          if (engine === undefined) engine = yield* findByName(name);

          // 2. ENSURE — a name taken a moment ago is a race.
          if (engine === undefined) {
            const created = yield* control
              .createPolicyEngine({
                name,
                description: redact(props.description),
                encryptionKeyArn: props.encryptionKeyArn,
                tags: desiredTags,
              })
              .pipe(
                retryWhileConflict,
                Effect.catchTag("ConflictException", () => Effect.undefined),
              );
            engine =
              created === undefined
                ? yield* findByName(name)
                : yield* getOrUndefined(created.policyEngineId);
          }
          if (engine === undefined) {
            return yield* new AgentCoreProvisioningFailed({
              message: `policy engine '${name}' was neither created nor found`,
            });
          }
          engine = (yield* waitForSettled(engine.policyEngineId)) ?? engine;

          // 3. SYNC — the description, from OBSERVED state.
          if ((unredact(engine.description) ?? undefined) !== props.description) {
            yield* control
              .updatePolicyEngine({
                policyEngineId: engine.policyEngineId,
                description: { optionalValue: redact(props.description) },
              })
              .pipe(retryWhileConflict);
            engine = (yield* waitForSettled(engine.policyEngineId)) ?? engine;
          }
          if (engine.status === "CREATE_FAILED" || engine.status === "UPDATE_FAILED") {
            return yield* new AgentCoreProvisioningFailed({
              message: `policy engine '${name}' is ${engine.status}: ${engine.statusReasons.join("; ")}`,
            });
          }
          yield* syncAgentCoreTags(engine.policyEngineArn, desiredTags);

          // 4. RETURN fresh attributes.
          yield* session.note(engine.policyEngineId);
          return toAttributes(engine);
        }),

        delete: Effect.fn(function* ({ output }) {
          // An engine a gateway or a policy still uses is refused for a moment.
          yield* control.deletePolicyEngine({ policyEngineId: output.policyEngineId }).pipe(
            retryWhileConflict,
            Effect.catchTag("ResourceNotFoundException", () => Effect.undefined),
          );
          yield* getOrUndefined(output.policyEngineId).pipe(
            Effect.repeat({
              schedule: Schedule.fixed("3 seconds"),
              until: (engine) => engine === undefined,
              times: 30,
            }),
          );
        }),
      };
    }),
  );
