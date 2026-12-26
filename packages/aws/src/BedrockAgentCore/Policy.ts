import * as control from "@distilled.cloud/aws/bedrock-agentcore-control";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import {
  AgentCoreProvisioningFailed,
  createAgentCoreName,
  redact,
  retryWhileConflict,
  unredact,
} from "./internal.ts";

export interface PolicyProps {
  /**
   * The id of the policy engine the policy belongs to. Changing it replaces
   * the policy.
   */
  policyEngineId: string;
  /**
   * Name of the policy. Must match `[A-Za-z][A-Za-z0-9_]{0,47}`. If
   * omitted, a deterministic physical name is generated. Changing it
   * replaces the policy.
   */
  name?: string;
  /**
   * A description of the policy.
   */
  description?: string;
  /**
   * The Cedar statement: who may call which tool of which gateway, and
   * when. A tool is the action `AgentCore::Action::"<target>___<tool>"`,
   * a gateway the resource `AgentCore::Gateway::"<gateway ARN>"`, and a
   * call's arguments are `context.input`.
   */
  statement: string;
  /**
   * Whether a statement the service has findings about is refused.
   * `FAIL_ON_ANY_FINDINGS` checks it against the tools of the gateways the
   * engine is attached to; `IGNORE_ALL_FINDINGS` stores it as written.
   * @default "FAIL_ON_ANY_FINDINGS"
   */
  validationMode?: control.PolicyValidationMode;
  /**
   * Whether the policy decides (`ACTIVE`) or is only evaluated and logged
   * (`LOG_ONLY`).
   * @default "ACTIVE"
   */
  enforcementMode?: control.EnforcementMode;
}

export interface Policy extends Resource<
  "AWS.BedrockAgentCore.Policy",
  PolicyProps,
  {
    /**
     * The unique identifier of the policy.
     */
    policyId: string;
    /**
     * The ARN of the policy.
     */
    policyArn: string;
    /**
     * The id of the policy engine the policy belongs to.
     */
    policyEngineId: string;
    /**
     * Name of the policy.
     */
    name: string;
    /**
     * Current status of the policy (e.g. `ACTIVE`).
     */
    status: string;
  },
  never,
  undefined,
  PolicyLookup
> {}

/**
 * Props for {@link Policy.lookup}: find a policy this stack doesn't manage,
 * in the ambient account and region.
 */
export interface PolicyLookup {
  /** The id of the policy engine the existing policy belongs to. */
  policyEngineId: string;
  /** The id of the existing policy. */
  policyId: string;
}

/**
 * A Cedar policy in an Amazon Bedrock AgentCore policy engine: one rule
 * about which tool calls a gateway lets through.
 *
 * A gateway that enforces an engine refuses every call no policy permits,
 * and a `forbid` wins over any `permit`. The gateway decides, with the
 * call's real arguments, so a rule holds whatever the model was told.
 *
 * ### Permitting calls
 * **Example:** Every tool of one gateway
 * ```typescript
 * import * as AWS from "@alchemy.run/aws";
 * import * as Output from "alchemy/Output";
 *
 * const allow = yield* AWS.BedrockAgentCore.Policy("AllowTools", {
 *   policyEngineId: rules.policyEngineId,
 *   statement: Output.interpolate`permit(principal, action, resource == AgentCore::Gateway::"${gateway.gatewayArn}");`,
 *   // The service reports a policy that permits everything as a finding.
 *   validationMode: "IGNORE_ALL_FINDINGS",
 * });
 * ```
 *
 * ### Limiting a tool
 * **Example:** Refunds under a thousand
 * ```typescript
 * const refunds = yield* AWS.BedrockAgentCore.Policy("SmallRefunds", {
 *   policyEngineId: rules.policyEngineId,
 *   statement: Output.interpolate`forbid(
 *     principal,
 *     action == AgentCore::Action::"Refunds___process_refund",
 *     resource == AgentCore::Gateway::"${gateway.gatewayArn}"
 *   ) when { context.input.amount >= 1000 };`,
 * });
 * ```
 *
 * @resource
 */
export const Policy = Resource<Policy>("AWS.BedrockAgentCore.Policy");

/** Statuses indicating an in-flight transition to wait out. */
const TRANSIENT = new Set(["CREATING", "UPDATING", "DELETING"]);

/** A Cedar statement without the spacing that never changes what it says. */
const normalized = (statement: string | undefined) => (statement ?? "").replace(/\s+/g, " ").trim();

export const PolicyProvider = () =>
  Provider.effect(
    Policy,
    Effect.gen(function* () {
      const createName = Effect.fn(function* (id: string, props: Pick<PolicyProps, "name">) {
        return props.name ?? (yield* createAgentCoreName(id));
      });

      const getOrUndefined = Effect.fn(function* (policyEngineId: string, policyId: string) {
        return yield* control
          .getPolicy({ policyEngineId, policyId })
          .pipe(Effect.catchTag("ResourceNotFoundException", () => Effect.undefined));
      });

      const findByName = Effect.fn(function* (policyEngineId: string, name: string) {
        const pages = yield* control.listPolicies.pages({ policyEngineId }).pipe(
          Stream.runCollect,
          // An engine that is gone has no policies.
          Effect.catchTag("ResourceNotFoundException", () => Effect.succeed([])),
        );
        const summary = Array.from(pages)
          .flatMap((page) => page.policies ?? [])
          .find((each) => each.name === name && each.status !== "DELETING");
        return summary === undefined
          ? undefined
          : yield* getOrUndefined(policyEngineId, summary.policyId);
      });

      const waitForSettled = Effect.fn(function* (policyEngineId: string, policyId: string) {
        return yield* getOrUndefined(policyEngineId, policyId).pipe(
          Effect.repeat({
            schedule: Schedule.fixed("3 seconds"),
            until: (policy) => policy === undefined || !TRANSIENT.has(policy.status),
            times: 40,
          }),
        );
      });

      const toAttributes = (policy: control.GetPolicyResponse) => ({
        policyId: policy.policyId,
        policyArn: policy.policyArn,
        policyEngineId: policy.policyEngineId,
        name: policy.name,
        status: policy.status as string,
      });

      /** Delete a policy and wait until it is gone. */
      const remove = Effect.fn(function* (policyEngineId: string, policyId: string) {
        yield* control.deletePolicy({ policyEngineId, policyId }).pipe(
          retryWhileConflict,
          Effect.catchTag("ResourceNotFoundException", () => Effect.undefined),
        );
        // The engine cannot be deleted while a policy of it remains.
        yield* getOrUndefined(policyEngineId, policyId).pipe(
          Effect.repeat({
            schedule: Schedule.fixed("3 seconds"),
            until: (policy) => policy === undefined,
            times: 30,
          }),
        );
      });

      /** The statement a policy holds, however it was given. */
      const statementOf = (policy: control.GetPolicyResponse) =>
        policy.definition.cedar?.statement ?? policy.definition.policy?.statement;

      return {
        stables: ["policyId", "policyArn", "policyEngineId", "name"],

        diff: Effect.fn(function* ({ id, olds, news, output }) {
          if (!isResolved(news)) return;
          const name = output?.name ?? (yield* createName(id, olds));
          if (
            (news.name !== undefined && news.name !== name) ||
            news.policyEngineId !== (output?.policyEngineId ?? olds.policyEngineId)
          ) {
            return { action: "replace" } as const;
          }
        }),

        lookup: Effect.fn(function* ({ policyEngineId, policyId }) {
          const policy = yield* getOrUndefined(policyEngineId, policyId);
          return policy === undefined || policy.status === "DELETING"
            ? undefined
            : toAttributes(policy);
        }),

        read: Effect.fn(function* ({ id, olds, output }) {
          const policyEngineId = output?.policyEngineId ?? olds?.policyEngineId;
          if (policyEngineId === undefined) return undefined;
          const policy = output?.policyId
            ? yield* getOrUndefined(policyEngineId, output.policyId)
            : yield* findByName(policyEngineId, yield* createName(id, olds ?? {}));
          return policy === undefined || policy.status === "DELETING"
            ? undefined
            : toAttributes(policy);
        }),

        reconcile: Effect.fn(function* ({ id, news: props, output, session }) {
          const name = output?.name ?? (yield* createName(id, props));
          const policyEngineId = props.policyEngineId;
          const enforcementMode = props.enforcementMode ?? "ACTIVE";
          const definition: control.PolicyDefinition = { cedar: { statement: props.statement } };

          // 1. OBSERVE
          let policy = output?.policyId
            ? yield* getOrUndefined(policyEngineId, output.policyId)
            : undefined;
          if (policy === undefined) policy = yield* findByName(policyEngineId, name);
          // A policy the service refused holds its name and decides
          // nothing: it is made again from what is declared now.
          if (policy?.status === "CREATE_FAILED") {
            yield* remove(policyEngineId, policy.policyId);
            policy = undefined;
          }

          // 2. ENSURE — a name taken a moment ago is a race.
          if (policy === undefined) {
            const created = yield* control
              .createPolicy({
                policyEngineId,
                name,
                description: redact(props.description),
                definition,
                validationMode: props.validationMode,
                enforcementMode,
              })
              .pipe(
                retryWhileConflict,
                Effect.catchTag("ConflictException", () => Effect.undefined),
              );
            policy =
              created === undefined
                ? yield* findByName(policyEngineId, name)
                : yield* getOrUndefined(policyEngineId, created.policyId);
          }
          if (policy === undefined) {
            return yield* new AgentCoreProvisioningFailed({
              message: `policy '${name}' was neither created nor found`,
            });
          }
          policy = (yield* waitForSettled(policyEngineId, policy.policyId)) ?? policy;
          if (policy.status === "CREATE_FAILED") {
            // Nothing is left behind: a refused policy would keep its
            // engine from being deleted.
            yield* remove(policyEngineId, policy.policyId);
            return yield* new AgentCoreProvisioningFailed({
              message: `policy '${name}' was refused: ${policy.statusReasons.join("; ")}`,
            });
          }

          // 3. SYNC — converge the mutable settings from OBSERVED state.
          const drifted =
            (unredact(policy.description) ?? undefined) !== props.description ||
            normalized(statementOf(policy)) !== normalized(props.statement) ||
            (policy.enforcementMode ?? "ACTIVE") !== enforcementMode;
          if (drifted) {
            yield* control
              .updatePolicy({
                policyEngineId,
                policyId: policy.policyId,
                description: { optionalValue: redact(props.description) },
                definition,
                validationMode: props.validationMode,
                enforcementMode,
              })
              .pipe(retryWhileConflict);
            policy = (yield* waitForSettled(policyEngineId, policy.policyId)) ?? policy;
          }
          if (policy.status === "UPDATE_FAILED") {
            return yield* new AgentCoreProvisioningFailed({
              message: `policy '${name}' is ${policy.status}: ${policy.statusReasons.join("; ")}`,
            });
          }

          // 4. RETURN fresh attributes.
          yield* session.note(policy.policyId);
          return toAttributes(policy);
        }),

        delete: Effect.fn(function* ({ output }) {
          yield* remove(output.policyEngineId, output.policyId);
        }),
      };
    }),
  );
